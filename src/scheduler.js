import {planStorage} from './backups.js'

export function clock(now = Date.now()) {
  const stamp = new Date(now + 8 * 3600000).toISOString()
  return { day: stamp.slice(0, 10), time: stamp.slice(11, 16),
    tomorrow: new Date(now + 32 * 3600000).toISOString().slice(0, 10) }
}

export class Notice extends Error {}
export class LoginRequired extends Notice {
  constructor() { super('请打开抖音聊天重新登录，核对后再试。') }
}
function seenToday(job,day) {
  return job.seenSent === day || (job.lastCheck?.day === day && job.lastCheck.result === 'skip')
}
function missed(job,data,day,time) {
  return !data.loginHold && job.time<=time &&
    ((job.enabled && job.checked && (job.start<=day || job.resumedDay===day)) || job.missedDay===day) &&
    data.days[job.id]!==day && job.pendingDay!==day && !seenToday(job,day)
}
export class NetworkUnavailable extends Notice {
  constructor() { super('暂时无法连接抖音聊天页。') }
}
export const requireThat = (ok, reason) => { if (!ok) throw new Notice(reason) }

const validTime = time => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)

function retime(entry,time,day) {
  if (entry.time===time) return
  entry.time=time
  if (entry.enabled && entry.checked) {
    if (entry.start>day) entry.start=day
    entry.verifyDay=day
    delete entry.resumedDay
  }
}

function cleanMessage(message) {
  requireThat(typeof message === 'string' && /[^\s\u200b-\u200d]/.test(message) && message.length <= 100 &&
    !/[\x00-\x1f\u2028\u2029]/.test(message), '每条文案需为 1 到 100 个字符的单行消息。')
  return message.trim()
}
function selectedMessage(job) {
  return job.messageIndex ? job.alternatives[job.messageIndex-1] : job.message
}
function advance(job) {
  const count=job.alternatives.length+1
  const step=job.rotation==='random' ? 1+Math.floor(Math.random()*(count-1)) : 1
  job.messageIndex=((job.messageIndex??0)+step)%count
}

export function validate(input) {
  const { name, id, time, message, skip } = input
  requireThat(typeof id === 'string' && /^0:1:\d+:\d+$/.test(id) &&
    typeof name === 'string' && name.trim() && name.length <= 120, '请重新读取好友单聊。')
  requireThat(validTime(time), '请选择有效时间。')
  requireThat(typeof skip === 'boolean', '请确认跳过规则。')
  const plan={id,name,time,message:cleanMessage(message),skip}
  if (input.alternatives!==undefined) {
    requireThat(Array.isArray(input.alternatives) && input.alternatives.length<=19,'每位好友最多设置 20 条文案。')
    if (input.alternatives.length) {
      requireThat(['sequence','random'].includes(input.rotation),'请选择轮换方式。')
      plan.alternatives=input.alternatives.map(cleanMessage)
      requireThat(new Set([plan.message,...plan.alternatives]).size===plan.alternatives.length+1,'请删除重复的文案。')
      plan.rotation=input.rotation
    }
  }
  return plan
}

export function storage(dir,now=Date.now) {
  return planStorage(dir,validate,()=>clock(now()).day)
}

export class Scheduler {
  constructor(store, chat, now = Date.now, changed = () => {}, alert = () => {}) {
    this.store = store
    this.data = store.load()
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
    const issue=this.store.backupIssue
    try { this.store.write(next, plansChanged) } catch {
      this.fault = true
      this.alert('storage')
      this.changed()
      throw new Notice('本地写入失败，调度已停止。请检查磁盘并重启。')
    }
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
  toggle(enabled, id = null, resumeOnly = false) {
    const {day, time, tomorrow} = clock(this.now())
    const targets = this.data.jobs.filter(j => (id === null || j.id === id) && (enabled
      ? !j.enabled && j.checked && (!resumeOnly || j.suspended)
      : j.enabled || j.missedDay===day || (id!==null && j.suspended)))
    const ids = new Set(targets.map(j => j.id))
    if (ids.size) this.persist(s => {
      for (const job of s.jobs) {
        if (!ids.has(job.id)) continue
        // Resuming never sends immediately. Offer today's earlier slot only
        // if this was a previously active plan, not a first-time activation.
        if (enabled && job.suspended && job.start<=day && time>=job.time) job.resumedDay=day
        else delete job.resumedDay
        if (!enabled && id===null && job.enabled) job.suspended=true
        else delete job.suspended
        delete job.missedDay
        job.enabled=enabled
        if (enabled) job.start = time >= job.time ? tomorrow : day
      }
    })
    return ids.size
  }
  async runBatch(sending, day, selected) {
    const jobs = selected || this.data.jobs.slice()
    requireThat(jobs.length, '请先添加好友。')
    const batch = {total:jobs.length, completed:0, ready:0, skip:0, failed:0, running:true}
    if (sending) Object.assign(batch, {sending:true, sent:0, uncertain:0, stopped:false})
    if (selected) batch.missed=true
    this.batch = batch
    try {
      for (const job of jobs) {
        if (this.closing) break
        if (sending && (batch.stopped || day !== clock(this.now()).day)) {
          batch.stopped = true
          break
        }
        this.checking = job.id
        this.changed()
        if (selected && !missed(this.data.jobs.find(j=>j.id===job.id),this.data,day,clock(this.now()).time)) {
          batch.skip++
          batch.completed++
          continue
        }
        if (sending && (this.data.days[job.id] === day || seenToday(job,day))) {
          this.log(job, '全部发送一次 · 今天已发过或已处理，跳过。', 'skip')
          batch.skip++
          batch.completed++
          continue
        }
        const result = sending
          ? await this.run({...job, skip:true}, selected ? 'missed' : 'batch')
          : await this.run(job, 'check')
        if (result.kind === 'paused') { batch.stopped=true; break }
        batch.completed++
        if (result.kind === 'error') {
          batch.failed++
          if (result.uncertain) batch.uncertain++
        }
        else if (result.skipped) batch.skip++
        else if (sending) batch.sent++
        else batch.ready++
        if (result.loginRequired) { batch.stopped=true; break }
      }
      return batch
    } finally {
      batch.running = false
      this.checking = null
    }
  }
  async action(op, input = {}) {
    if (op === 'status') return this.status()
    if (op === 'stopBatch' && this.batch?.sending && this.batch.running) {
      this.batch.stopped = true
      this.changed()
      return
    }
    // Pausing must remain available while a check or scheduled preflight is in progress.
    if (op === 'pauseAll') return this.toggle(false)
    if (op === 'toggle' && input.enabled === false) {
      requireThat(this.data.jobs.some(j => j.id === input.id), '找不到这项任务。')
      return this.toggle(false, input.id)
    }
    requireThat(!this.busy && !this.fault, '任务正在处理或调度已停止。')
    if (this.data.loginHold && ['once','sendAllOnce','sendMissed'].includes(op))
      throw new Notice('请重新登录并验证后再发送。')
    this.busy = true
    this.lastProgress=performance.now()
    this.changed()
    try {
      if (op==='recoverLogin') {
        const day=clock(this.now()).day
        requireThat(this.data.loginHold && input.confirmed===true && input.day===day,'请重新确认恢复定时。')
        const active=this.data.jobs.filter(j=>j.enabled && j.checked)
        const ids=(active.length ? active : this.data.jobs).map(j=>j.id)
        if (ids.length) await this.chat.verifyLogin(ids)
        requireThat(!this.closing && clock(this.now()).day===day,'日期或窗口已变化，请重新确认。')
        this.resetNetwork()
        this.persist(s=>{
          delete s.loginHold
          for(const j of s.jobs) {
            if (j.loginRequired && j.retryDay===day && j.enabled) {
              delete j.retryDay
              if (j.lastRun?.kind==='error' && j.lastRun.day===day) delete j.lastRun
            }
            delete j.loginRequired
            // A delayed automatic send must check today's history even for fixed plans.
            if (j.enabled && j.start<=day && j.time<=clock(this.now()).time) j.verifyDay=day
          }
        })
        return
      }
      if (op==='sendMissed') {
        const {day,time}=clock(this.now())
        requireThat(input.day===day && input.confirmed===true && input.revision===this.revision &&
          Array.isArray(input.ids) && input.ids.length>0,'计划或日期已变化，请重新预览。')
        const ids=new Set(input.ids)
        const jobs=this.data.jobs.filter(j=>ids.has(j.id) && missed(j,this.data,day,time))
        requireThat(jobs.length===input.ids.length,'补发范围已变化，请重新预览。')
        return await this.runBatch(true,day,jobs)
      }
      if (op === 'checkAll') return await this.runBatch(false)
      if (op === 'sendAllOnce') {
        requireThat(input.day === clock(this.now()).day && input.confirmed === true &&
          (input.revision===undefined || input.revision===this.revision),
          '计划或日期已变化，或操作未确认，请重新发起。')
        return await this.runBatch(true, input.day)
      }
      if (op === 'startAll') return this.toggle(true)
      if (op === 'resumeTimed') return this.toggle(true,null,true)
      if (op === 'open') return await this.chat.open()
      if (op === 'bind') {
        this.binding = await this.chat.current()
        return this.binding
      }
      const existing = this.data.jobs.find(j => j.id === input.id)
      if (op==='retimeMany') {
        const {day,time}=clock(this.now())
        requireThat(input.confirmed===true && input.day===day && input.revision===this.revision &&
          validTime(input.time) && input.due===(input.time<=time),'时间或计划已变化，请重新预览。')
        requireThat(Array.isArray(input.ids) && input.ids.length,'请选择要修改的好友。')
        const ids=new Set(input.ids)
        const jobs=this.data.jobs.filter(j=>ids.has(j.id))
        requireThat(jobs.length===input.ids.length,'好友名单已变化，请重新预览。')
        const count=jobs.filter(j=>j.time!==input.time).length
        if (count) this.persist(s=>{
          for(const j of s.jobs) if(ids.has(j.id)) retime(j,input.time,day)
          s.jobs.sort((a,b)=>a.time.localeCompare(b.time))
        },{plansChanged:true})
        return count
      }
      if (op === 'save') {
        const target = existing || this.binding
        requireThat(target && target.id === input.id, '请先读取当前单聊。')
        const job = validate({ ...input, id: target.id, name: target.name })
        const {day,time} = clock(this.now())
        if (input.preview) requireThat(existing && input.preview.day===day && input.preview.revision===this.revision,
          '计划或日期已变化，请重新打开编辑。')
        const sameMessages = existing && existing.message===job.message && existing.rotation===job.rotation &&
          JSON.stringify(existing.alternatives)===JSON.stringify(job.alternatives)
        const sameContent = sameMessages && existing.skip===job.skip
        const retimed = sameContent && existing.time!==job.time
        const active = retimed && existing.enabled && existing.checked
        if (active && input.preview && job.time<=time) requireThat(input.preview.due===true,
          '已到新的发送时间，请核对补发提示后重新保存。')
        if (sameContent && !retimed) {
          this.binding = null
          return 'unchanged'
        }
        this.persist(s => {
          const index = s.jobs.findIndex(j => j.id===job.id)
          if (retimed) {
            // Preserve the original trial and all daily guards. Only a real
            // edit of an active plan can move tomorrow's start back to today.
            retime(s.jobs[index],job.time,day)
          } else {
            const plan = { ...job, enabled: false, start: '', checked: false,
              retryDay:existing?.retryDay, pendingDay:existing?.pendingDay, seenSent:existing?.seenSent,
              lastRun:existing?.lastRun, loginRequired:existing?.loginRequired }
            if(job.alternatives) plan.messageIndex=sameMessages ? existing.messageIndex??0 :
              job.rotation==='random' ? Math.floor(Math.random()*(job.alternatives.length+1)) : 0
            if (existing) s.jobs[index]=plan
            else s.jobs.push(plan)
          }
          s.jobs.sort((a,b) => a.time.localeCompare(b.time))
        }, {plansChanged:true})
        this.binding = null
        this.batch = null
        if (!retimed) return 'check'
        if (!active) return 'paused'
        if (this.data.days[job.id]===day || seenToday(existing,day)) return 'protected'
        if (this.data.loginHold) return 'login'
        return job.time<=time ? 'due' : 'scheduled'
      }
      requireThat(existing, '找不到这项任务。')
      if (op === 'check') {
        this.batch = null
        this.checking = existing.id
        return await this.run(existing, 'check')
      }
      if (op === 'once') {
        const { day } = clock(this.now())
        requireThat(input.confirmed === true && input.day === day, '请重新核对今天的发送内容并确认。')
        requireThat(this.data.days[existing.id] !== day, '这位好友今天已处理，已阻止重复发送。')
        const retry = existing.retryDay === day
        requireThat(!retry || !seenToday(existing,day), '今天已发过，已阻止补发。')
        const once = validate({ ...existing, alternatives:undefined, message: input.message, skip: retry || input.skip })
        return await this.run(once, 'once')
      }
      if (op === 'remove') {
        this.persist(s => { s.jobs = s.jobs.filter(j => j.id !== input.id) }, {plansChanged:true})
        this.batch = null
        return
      }
      requireThat(op === 'toggle' && input.enabled === true, '操作无效。')
      requireThat(existing.checked, '请先通过试运行。')
      return this.toggle(true, input.id)
    } finally { this.busy = false; this.checking = null; this.changed() }
  }
  async run(job, mode) {
    const check = mode === 'check'
    const bulk = mode === 'batch' || mode === 'missed'
    const manual = mode === 'once' || bulk
    const day = clock(this.now()).day
    let locked = false
    const paused = () => !locked && (this.closing || (bulk && this.batch.stopped) ||
      (mode==='missed' && !missed(this.data.jobs.find(j=>j.id===job.id),this.data,day,clock(this.now()).time)) ||
      (mode === 'scheduled' && !this.data.jobs.find(j => j.id === job.id)?.enabled))
    const reserve = () => {
      requireThat(!paused(), '计划已暂停。')
      requireThat(!locked && !check && clock(this.now()).day === day &&
        this.data.days[job.id] !== day, '日期变化或今日已处理，停止发送。')
      this.sendingId = job.id
      this.log(job, '已锁定今日任务，若执行中断请手动核对。', 'pending', true)
      locked = true
    }
    let detail, kind, skipped = false, loginRequired = false
    try {
      const target=job.alternatives ? {...job,message:selectedMessage(job)} : job
      const result = await this.chat.process(target, day, check, reserve)
      this.resetNetwork()
      skipped = result === 'skip'
      kind = check ? 'check' : result === 'skip' ? 'skip' : 'sent'
      detail = check ? (result === 'skip' ? '试运行通过，今天已发过，会跳过。' : '试运行通过，未输入或发送消息。')
        : result === 'skip' ? '已看到你今天发过消息，跳过。' : '网页已显示新消息，请以抖音为准。'
    } catch (e) {
      if (this.fault) throw e
      if (paused()) return { kind:'paused', detail:'计划已暂停。' }
      if (mode === 'scheduled' && !locked && e instanceof NetworkUnavailable) {
        const now = this.now()
        if (clock(now).day!==day) return {kind:'deferred'}
        const minutes=[1,2,5,10][Math.min(this.networkFailures++,3)]
        const midnight=Date.parse(day+'T00:00:00+08:00')+86400000
        const lastTry=now<midnight-60000 ? midnight-60000 : midnight
        this.retryDate=day
        this.retryAfter=Math.min(now+minutes*60000,lastTry)
        detail = '暂时无法连接抖音，未发送。当日稍后自动重试。'
        const last = this.data.logs[0]
        if (last?.kind !== 'deferred' || last.day !== day) {
          this.log(job,detail,'deferred')
          this.alert('offline')
        }
        return {kind:'deferred',detail}
      }
      kind = 'error'
      detail = (check ? '试运行失败。' : '') + (e instanceof Notice ? e.message : '无法确认网页状态，请检查登录和网络。')
      loginRequired = e instanceof LoginRequired
      if (loginRequired) detail+=' 定时队列已暂停，验证登录后可恢复。'
      else if (manual) detail += locked ? ' 今日不再发送，请核对聊天记录。' : ' 未进入发送阶段。'
      else if (!check) detail += locked ? ' 今日不再发送，请核对聊天记录。' : ' 发送前失败，计划已暂停。排查后可手动补发。'
      if (loginRequired) this.alert('login')
      else if (!check) this.alert(locked ? 'uncertain' : 'failed')
    } finally { this.sendingId = null }
    if (paused()) return { kind:'paused', detail:'计划已暂停。' }
    if (manual) detail = (mode==='missed' ? '补发遗漏 · ' : bulk ? '全部发送一次 · ' : '发送一次 · ') + detail
    const markDay = ['scheduled','missed'].includes(mode) && skipped && !locked && day === clock(this.now()).day
    this.log(job, detail, kind, markDay, s => {
      const entry = s.jobs.find(j => j.id === job.id)
      if (loginRequired) { entry.loginRequired = true; s.loginHold=true }
      else if (!s.loginHold && kind !== 'error') delete entry.loginRequired
      if (!check) {
        entry.lastRun = {day,kind,time:clock(this.now()).time}
        if (kind==='error') entry.lastRun.detail=detail
        if (entry.alternatives?.length && kind==='sent' && locked && mode!=='once') advance(entry)
        if (kind === 'error' && !locked) entry.retryDay = day
        else delete entry.retryDay
        if (kind !== 'error') delete entry.pendingDay
        if (kind!=='error' || locked) delete entry.missedDay
        else if (mode==='scheduled' && !loginRequired) entry.missedDay=day
      }
      if (loginRequired || (check && s.loginHold && kind==='error')) return
      if (!check && !skipped && (manual || kind !== 'error')) return
      if (skipped) entry.seenSent = day
      if (!check && kind !== 'error') return
      entry.checked = kind === 'check'
      if (check) entry.lastCheck = {day, time:clock(this.now()).time, detail,
        result: entry.checked ? (skipped ? 'skip' : 'ready') : 'failed'}
      if (!entry.checked) {
        entry.enabled=false
        delete entry.suspended
      }
    })
    return {detail, kind, skipped, loginRequired, uncertain:locked && kind==='error'}
  }
  async drain(signal) {
    while (!signal?.aborted && await this.tick()) {
      // Let queued pause/exit commands run even for local skips.
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  async tick() {
    if (this.closing || this.busy || this.fault) return
    this.lastProgress=performance.now()
    const {day, time} = clock(this.now())
    if (this.retryDate && this.retryDate!==day) this.resetNetwork()
    if (this.data.loginHold || this.now()<this.retryAfter) return
    const job = this.data.jobs.find(j => j.enabled && j.checked && j.start <= day &&
      j.time <= time && this.data.days[j.id] !== day)
    if (!job) return
    this.busy = true
    this.changed()
    try {
      const target=job.verifyDay===day ? {...job,skip:true} : job
      if (target.skip && seenToday(target,day)) {
        const detail='今天已经确认发过消息，自动跳过。'
        this.log(job,detail,'skip',true,s=>{
          const entry=s.jobs.find(j=>j.id===job.id)
          entry.lastRun={day,time,kind:'skip'}
          delete entry.retryDay
          delete entry.missedDay
        })
        return {kind:'skip',detail,skipped:true}
      }
      return await this.run(target,'scheduled')
    }
    finally { this.busy = false; this.changed() }
  }
}
