import {clock, requireThat, Notice, LoginRequired, NetworkUnavailable} from './domain.js'
import {missed, selectedMessage, advance} from './plans.js'
import {record} from './history.js'
import {deferNetwork} from './recovery.js'

export async function run(service, job, mode) {
  const check = mode === 'check'
  const bulk = mode === 'batch' || mode === 'missed'
  const manual = mode === 'once' || bulk
  const day = clock(service.now()).day
  let locked = false
  const paused = () => !locked && (service.closing || (manual && service.blocked?.()) || (bulk && service.batch.stopped) ||
    (mode==='missed' && !missed(service.data.jobs.find(j=>j.id===job.id),service.data,day,clock(service.now()).time)) ||
    (mode === 'scheduled' && (service.blocked?.() || !service.data.jobs.find(j => j.id === job.id)?.enabled)))
  const reserve = () => {
    requireThat(!paused(), '计划已暂停。')
    requireThat(!locked && !check && clock(service.now()).day === day &&
      service.data.days[job.id] !== day, '日期变化或今日已处理，停止发送。')
    service.sendingId = job.id
    service.log(job, '已锁定今日任务，若执行中断请手动核对。', 'pending', true,s=>record(s,day,'pending'))
    locked = true
  }
  let detail, kind, skipped = false, loginRequired = false
  try {
    const target=job.alternatives ? {...job,message:selectedMessage(job)} : job
    const result = await service.chat.process(target, day, check, reserve)
    service.resetNetwork()
    skipped = result === 'skip'
    kind = check ? 'check' : result === 'skip' ? 'skip' : 'sent'
    detail = check ? (result === 'skip' ? '试运行通过，今天已发过，会跳过。' : '试运行通过，未输入或发送消息。')
      : result === 'skip' ? '已看到你今天发过消息，跳过。' : '网页已显示新消息，请以抖音为准。'
  } catch (e) {
    if (service.fault) throw e
    if (paused()) return { kind:'paused', detail:'计划已暂停。' }
    if (mode === 'scheduled' && !locked && e instanceof NetworkUnavailable) {
      return deferNetwork(service,job,day)
    }
    kind = 'error'
    detail = (check ? '试运行失败。' : '') + (e instanceof Notice ? e.message : '无法确认网页状态，请检查登录和网络。')
    loginRequired = e instanceof LoginRequired
    if (loginRequired) detail+=' 定时队列已暂停，验证登录后可恢复。'
    else if (manual) detail += locked ? ' 今日不再发送，请核对聊天记录。' : ' 未进入发送阶段。'
    else if (!check) detail += locked ? ' 今日不再发送，请核对聊天记录。' : ' 发送前失败，计划已暂停。排查后可手动补发。'
    if (loginRequired) service.alert('login')
    else if (!check) service.alert(locked ? 'uncertain' : 'failed')
  } finally { service.sendingId = null }
  if (paused()) return { kind:'paused', detail:'计划已暂停。' }
  if (manual) detail = (mode==='missed' ? '补发遗漏 · ' : bulk ? '全部发送一次 · ' : '发送一次 · ') + detail
  const markDay = ['scheduled','missed'].includes(mode) && skipped && !locked && day === clock(service.now()).day
  service.log(job, detail, kind, markDay, s => {
    const entry = s.jobs.find(j => j.id === job.id)
    if (loginRequired) { entry.loginRequired = true; s.loginHold=true }
    else if (!s.loginHold && kind !== 'error') delete entry.loginRequired
    if (!check) {
      record(s,day,kind,locked)
      entry.lastRun = {day,kind,time:clock(service.now()).time}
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
    if (check) entry.lastCheck = {day, time:clock(service.now()).time, detail,
      result: entry.checked ? (skipped ? 'skip' : 'ready') : 'failed'}
    if (!entry.checked) {
      entry.enabled=false
      delete entry.suspended
    }
  })
  return {detail, kind, skipped, loginRequired, uncertain:locked && kind==='error'}
}
