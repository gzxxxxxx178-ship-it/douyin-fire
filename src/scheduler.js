import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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
export class NetworkUnavailable extends Notice {
  constructor() { super('暂时无法连接抖音聊天页。') }
}
export const requireThat = (ok, reason) => { if (!ok) throw new Notice(reason) }

export function validate(input) {
  const { name, id, time, message, skip } = input
  requireThat(typeof id === 'string' && /^0:1:\d+:\d+$/.test(id) &&
    typeof name === 'string' && name.trim() && name.length <= 120, '请重新读取好友单聊。')
  requireThat(typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time), '请选择有效时间。')
  requireThat(typeof message === 'string' && /[^\s\u200b-\u200d]/.test(message) && message.length <= 100 &&
    !/[\x00-\x1f\u2028\u2029]/.test(message), '请输入 1 到 100 个字符的单行消息。')
  requireThat(typeof skip === 'boolean', '请确认跳过规则。')
  return { id, name, time, message: message.trim(), skip }
}

export function storage(dir) {
  const path = join(dir, 'state.json')
  return {
    load() {
      if (!existsSync(path)) return { jobs: [], days: {}, logs: [] }
      const state = JSON.parse(readFileSync(path, 'utf8'))
      for (const job of state.jobs) {
        validate(job)
        requireThat(typeof job.enabled === 'boolean' && typeof job.start === 'string', '配置有误')
      }
      requireThat(state.days && Array.isArray(state.logs), '记录不完整')
      return state
    },
    write(data) {
      writeFileSync(path + '.tmp', JSON.stringify(data), { flush: true })
      renameSync(path + '.tmp', path)
    }
  }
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
    this.batch = null
    this.checking = null
  }
  status() {
    const {day, time, tomorrow} = clock(this.now())
    const {jobs, logs, days} = this.data
    return { day, time, busy: this.busy, fault: this.fault, logs, revision:this.revision,
      batch: this.batch && {...this.batch}, checking: this.checking,
      jobs: jobs.map(j => ({ ...j, today: days[j.id] === day,
        skipBatch: days[j.id] === day || seenToday(j,day),
        retry: days[j.id] !== day && j.retryDay === day && !seenToday(j,day),
        uncertain: days[j.id] === day && j.pendingDay === day,
        next: days[j.id] === day || j.start >= tomorrow ? '明天' : '今天' })) }
  }
  persist(change) {
    const next = structuredClone(this.data)
    change(next)
    try { this.store.write(next) } catch {
      this.fault = true
      this.alert('storage')
      this.changed()
      throw new Notice('本地写入失败，调度已停止。请检查磁盘并重启。')
    }
    this.data = next
    this.revision++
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
  toggle(enabled, id = null) {
    const {day, time, tomorrow} = clock(this.now())
    const targets = this.data.jobs.filter(j => (id === null || j.id === id) &&
      j.enabled !== enabled && (!enabled || j.checked))
    const ids = new Set(targets.map(j => j.id))
    if (ids.size) this.persist(s => {
      for (const job of s.jobs) {
        if (!ids.has(job.id)) continue
        job.enabled = enabled
        if (enabled) job.start = time >= job.time ? tomorrow : day
      }
    })
    return ids.size
  }
  async runBatch(sending, day) {
    const jobs = this.data.jobs.slice()
    requireThat(jobs.length, '请先添加好友。')
    const batch = {total:jobs.length, completed:0, ready:0, skip:0, failed:0, running:true}
    if (sending) Object.assign(batch, {sending:true, sent:0, stopped:false})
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
        if (sending && (this.data.days[job.id] === day || seenToday(job,day))) {
          this.log(job, '全部发送一次 · 今天已发过或已处理，跳过。', 'skip')
          batch.skip++
          batch.completed++
          continue
        }
        const result = sending
          ? await this.run({...job, skip:true}, 'batch')
          : await this.run(job, 'check')
        if (result.kind === 'paused') break
        batch.completed++
        if (result.kind === 'error') batch.failed++
        else if (result.skipped) batch.skip++
        else if (sending) batch.sent++
        else batch.ready++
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
    this.busy = true
    this.changed()
    try {
      if (op === 'checkAll') return await this.runBatch(false)
      if (op === 'sendAllOnce') {
        requireThat(input.day === clock(this.now()).day && input.confirmed === true,
          '日期已变化或操作未确认，请重新发起。')
        return await this.runBatch(true, input.day)
      }
      if (op === 'startAll') return this.toggle(true)
      if (op === 'open') return await this.chat.open()
      if (op === 'bind') {
        this.binding = await this.chat.current()
        return this.binding
      }
      const existing = this.data.jobs.find(j => j.id === input.id)
      if (op === 'save') {
        const target = existing || this.binding
        requireThat(target && target.id === input.id, '请先读取当前单聊。')
        const job = validate({ ...input, id: target.id, name: target.name })
        this.persist(s => {
          s.jobs = s.jobs.filter(j => j.id !== job.id)
          s.jobs.push({ ...job, enabled: false, start: '', checked: false,
            retryDay:existing?.retryDay, pendingDay:existing?.pendingDay, seenSent:existing?.seenSent,
            lastRun:existing?.lastRun, loginRequired:existing?.loginRequired })
          s.jobs.sort((a,b) => a.time.localeCompare(b.time))
        })
        this.binding = null
        this.batch = null
        return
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
        const once = validate({ ...existing, message: input.message, skip: retry || input.skip })
        return await this.run(once, 'once')
      }
      if (op === 'remove') {
        this.persist(s => { s.jobs = s.jobs.filter(j => j.id !== input.id) })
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
    const bulk = mode === 'batch'
    const manual = mode === 'once' || bulk
    const day = clock(this.now()).day
    let locked = false
    const paused = () => !locked && (this.closing || (bulk && this.batch.stopped) ||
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
      const result = await this.chat.process(job, day, check, reserve)
      skipped = result === 'skip'
      kind = check ? 'check' : result === 'skip' ? 'skip' : 'sent'
      detail = check ? (result === 'skip' ? '试运行通过，今天已发过，会跳过。' : '试运行通过，未输入或发送消息。')
        : result === 'skip' ? '已看到你今天发过消息，跳过。' : '网页已显示新消息，请以抖音为准。'
    } catch (e) {
      if (this.fault) throw e
      if (paused()) return { kind:'paused', detail:'计划已暂停。' }
      if (mode === 'scheduled' && !locked && e instanceof NetworkUnavailable) {
        const now = this.now()
        this.retryAfter = now - now % 60000 + 60000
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
      if (manual) detail += locked ? ' 今日不再发送，请核对聊天记录。' : ' 未进入发送阶段。'
      else if (!check) detail += locked ? ' 今日不再发送，请核对聊天记录。' : ' 发送前失败，计划已暂停。排查后可手动补发。'
      loginRequired = e instanceof LoginRequired
      if (loginRequired) this.alert('login')
      else if (!check) this.alert(locked ? 'uncertain' : 'failed')
    } finally { this.sendingId = null }
    if (paused()) return { kind:'paused', detail:'计划已暂停。' }
    if (manual) detail = (bulk ? '全部发送一次 · ' : '发送一次 · ') + detail
    const markDay = mode === 'scheduled' && skipped && !locked && day === clock(this.now()).day
    this.log(job, detail, kind, markDay, s => {
      const entry = s.jobs.find(j => j.id === job.id)
      if (loginRequired) entry.loginRequired = true
      else if (kind !== 'error') delete entry.loginRequired
      if (!check) {
        entry.lastRun = {day,kind}
        if (kind === 'error' && !locked) entry.retryDay = day
        else delete entry.retryDay
        if (kind !== 'error') delete entry.pendingDay
      }
      if (!check && !skipped && (manual || kind !== 'error')) return
      if (skipped) entry.seenSent = day
      if (!check && kind !== 'error') return
      entry.checked = kind === 'check'
      if (check) entry.lastCheck = {day, time:clock(this.now()).time, detail,
        result: entry.checked ? (skipped ? 'skip' : 'ready') : 'failed'}
      if (!entry.checked) entry.enabled = false
    })
    return {detail, kind, skipped}
  }
  async tick() {
    if (this.closing || this.busy || this.fault || this.now() < this.retryAfter) return
    const {day, time} = clock(this.now())
    const job = this.data.jobs.find(j => j.enabled && j.checked && j.start <= day &&
      j.time <= time && this.data.days[j.id] !== day)
    if (!job) return
    this.busy = true
    this.changed()
    try { return await this.run(job, 'scheduled') }
    finally { this.busy = false; this.changed() }
  }
}
