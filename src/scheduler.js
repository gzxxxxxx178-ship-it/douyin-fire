import {record, historyWindow, reportHistory} from './history.js'
import {previewImport, commitImport} from './migration.js'
import {clock, Notice, requireThat} from './domain.js'
import {missed, seenToday, selectedMessage, savePlan, toggle, validate} from './plans.js'
import {run} from './execution.js'
import {runBatch} from './batch.js'
import {recoverLogin} from './recovery.js'
import {planStorage} from './backups.js'

export * from './domain.js'
export {validate}

export function storage(dir,now=Date.now) {
  return planStorage(dir,validate,()=>clock(now()).day)
}

export class Scheduler {
  constructor(store, chat, now = Date.now, changed = () => {}, alert = () => {}) {
    this.store = store
    this.data = store.load()
    if (this.data.history) {
      const clean=historyWindow(this.data,clock(now()).day)
      this.historyDirty=JSON.stringify(clean)!==JSON.stringify(this.data.history)
      this.data.history=clean
    }
    this.chat = chat
    this.now = now
    this.changed = changed
    this.alert = alert
    this.closing = false
    this.revision = 0
    this.busy = false
    this.binding = null
    this.fault = false
    this.retryAfter = 0
    this.networkFailures = 0
    this.retryDate = ''
    this.batch = null
    this.checking = null
    this.lastProgress = performance.now()
    if (this.data.restoredDay===clock(now()).day) alert('restored')
    if (this.store.backupIssue) alert('backup')
  }
  online() {
    if (!this.retryAfter) return false
    this.retryAfter=0
    this.changed()
    return true
  }
  resetNetwork() {
    this.retryAfter=0
    this.retryDate=''
    this.networkFailures=0
  }
  status() {
    const {day, time, tomorrow} = clock(this.now())
    const {jobs, logs, days} = this.data
    return { day, time, busy: this.busy, fault: this.fault, logs, revision:this.revision,
      loginHold:!!this.data.loginHold, restored:this.data.restoredDay===day,
      backupIssue:!!this.store.backupIssue,
      retryAt:this.retryAfter>this.now() ? new Date(this.retryAfter + 8 * 3600000).toISOString().slice(11,19) : '',
      batch: this.batch && {...this.batch}, checking: this.checking,
      jobs: jobs.map(j => ({ ...j, nextMessage:selectedMessage(j), today: days[j.id] === day,
        missed:missed(j,this.data,day,time),
        skipBatch: days[j.id] === day || seenToday(j,day),
        retry: days[j.id] !== day && j.retryDay === day && !seenToday(j,day),
        uncertain: days[j.id] === day && j.pendingDay === day,
        next: days[j.id] === day || j.start >= tomorrow ? '明天' : '今天' })) }
  }
  persist(change, {plansChanged=false} = {}) {
    const next = structuredClone(this.data)
    change(next)
    if (next.history) next.history=historyWindow(next,clock(this.now()).day)
    const issue=this.store.backupIssue
    try { this.store.write(next, plansChanged) } catch {
      this.fault = true
      this.alert('storage')
      this.changed()
      throw new Notice('本地写入失败，调度已停止。请检查磁盘并重启。')
    }
    this.historyDirty=false
    this.data = next
    if (!issue && this.store.backupIssue) this.alert('backup')
    this.revision++
    this.lastProgress=performance.now()
    this.changed()
  }
  log(job, detail, kind, reserve = false, update) {
    const { day, time } = clock(this.now())
    this.persist(s => {
      update?.(s)
      if (reserve) {
        s.days[job.id] = day
        if (kind === 'pending') s.jobs.find(j=>j.id===job.id).pendingDay = day
      }
      if (s.logs[0]?.pendingFor === job.id && kind !== 'check') s.logs.shift()
      s.logs.unshift({day, time, name: job.name, detail, kind,
        ...(kind === 'pending' ? {pendingFor:job.id} : {})})
      s.logs.length = Math.min(s.logs.length, 50)
      for (const id of Object.keys(s.days)) if (s.days[id] < day) delete s.days[id]
    })
  }
  async action(op, input = {}) {
    if (op === 'status') return this.status()
    if (op==='history') return reportHistory(this.data,clock(this.now()).day,input.period===30 ? 30 : 7)
    if (op==='cancelImport') { this.importPreview=null; return }
    if (op === 'stopBatch' && this.batch?.sending && this.batch.running) {
      this.batch.stopped = true
      this.changed()
      return
    }
    // Pausing must remain available while a check or scheduled preflight is in progress.
    if (op === 'pauseAll') return toggle(this, false)
    if (op === 'toggle' && input.enabled === false) {
      requireThat(this.data.jobs.some(j => j.id === input.id), '找不到这项任务。')
      return toggle(this, false, input.id)
    }
    requireThat(!this.busy && !this.fault, '任务正在处理或调度已停止。')
    if (this.data.loginHold && ['once','sendAllOnce','sendMissed'].includes(op))
      throw new Notice('请重新登录并验证后再发送。')
    this.busy = true
    this.lastProgress=performance.now()
    this.changed()
    try {
      if (op==='previewImport') return previewImport(this,input.text)
      if (op==='importPlans') return commitImport(this,input)
      if (op==='recoverLogin') return await recoverLogin(this,input)
      if (op==='retimeMany' || op==='save') return savePlan(this,op,input)
      if (op==='sendMissed') {
        const {day,time}=clock(this.now())
        requireThat(input.day===day && input.confirmed===true && input.revision===this.revision &&
          Array.isArray(input.ids) && input.ids.length>0,'计划或日期已变化，请重新预览。')
        const ids=new Set(input.ids)
        const jobs=this.data.jobs.filter(j=>ids.has(j.id) && missed(j,this.data,day,time))
        requireThat(jobs.length===input.ids.length,'补发范围已变化，请重新预览。')
        return await runBatch(this, true,day,jobs)
      }
      if (op === 'checkAll') return await runBatch(this, false)
      if (op === 'sendAllOnce') {
        requireThat(input.day === clock(this.now()).day && input.confirmed === true &&
          (input.revision===undefined || input.revision===this.revision),
          '计划或日期已变化，或操作未确认，请重新发起。')
        return await runBatch(this, true, input.day)
      }
      if (op === 'startAll') return toggle(this, true)
      if (op === 'resumeTimed') return toggle(this, true,null,true)
      if (op === 'open') return await this.chat.open()
      if (op === 'bind') {
        this.binding = await this.chat.current()
        return this.binding
      }
      const existing = this.data.jobs.find(j => j.id === input.id)
      requireThat(existing, '找不到这项任务。')
      if (op === 'check') {
        this.batch = null
        this.checking = existing.id
        return await run(this, existing, 'check')
      }
      if (op === 'once') {
        const { day } = clock(this.now())
        requireThat(input.confirmed === true && input.day === day, '请重新核对今天的发送内容并确认。')
        requireThat(this.data.days[existing.id] !== day, '这位好友今天已处理，已阻止重复发送。')
        const retry = existing.retryDay === day
        requireThat(!retry || !seenToday(existing,day), '今天已发过，已阻止补发。')
        const once = validate({ ...existing, alternatives:undefined, message: input.message, skip: retry || input.skip })
        return await run(this, once, 'once')
      }
      if (op === 'remove') {
        this.persist(s => { s.jobs = s.jobs.filter(j => j.id !== input.id) }, {plansChanged:true})
        this.batch = null
        return
      }
      requireThat(op === 'toggle' && input.enabled === true, '操作无效。')
      requireThat(existing.checked, '请先通过试运行。')
      return toggle(this, true, input.id)
    } finally { this.busy = false; this.checking = null; this.changed() }
  }
  async drain(signal) {
    while (!signal?.aborted && await this.tick()) {
      // Let queued pause/exit commands run even for local skips.
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  async tick() {
    if (this.closing || this.busy || this.fault || this.blocked?.()) return
    this.lastProgress=performance.now()
    const {day, time} = clock(this.now())
    if (this.data.history && this.historyDay!==day) {
      this.historyDay=day
      const current=historyWindow(this.data,day)
      if (this.historyDirty || Object.keys(current).length!==Object.keys(this.data.history).length)
        this.persist(s=>{s.history=current})
    }
    if (this.retryDate && this.retryDate!==day) this.resetNetwork()
    if (this.data.loginHold || this.now()<this.retryAfter) return
    const job = this.data.jobs.find(j => j.enabled && j.checked && j.start <= day &&
      j.time <= time && this.data.days[j.id] !== day)
    if (!job) return
    this.busy = true
    this.changed()
    try {
      const target=job.verifyDay===day || this.forceCheck?.(job,day) ? {...job,skip:true} : job
      if (target.skip && seenToday(target,day)) {
        const detail='今天已经确认发过消息，自动跳过。'
        this.log(job,detail,'skip',true,s=>{
          const entry=s.jobs.find(j=>j.id===job.id)
          record(s,day,'skip')
          entry.lastRun={day,time,kind:'skip'}
          delete entry.retryDay
          delete entry.missedDay
        })
        return {kind:'skip',detail,skipped:true}
      }
      return await run(this, target,'scheduled')
    }
    finally { this.busy = false; this.changed() }
  }
}
