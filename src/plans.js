import {clock, requireThat} from './domain.js'

export function seenToday(job,day) {
  return job.seenSent === day || (job.lastCheck?.day === day && job.lastCheck.result === 'skip')
}
export function missed(job,data,day,time) {
  return !data.loginHold && job.time<=time &&
    ((job.enabled && job.checked && (job.start<=day || job.resumedDay===day)) || job.missedDay===day) &&
    data.days[job.id]!==day && job.pendingDay!==day && !seenToday(job,day)
}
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
export function selectedMessage(job) {
  return job.messageIndex ? job.alternatives[job.messageIndex-1] : job.message
}
export function advance(job) {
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

export function toggle(service, enabled, id = null, resumeOnly = false) {
  const {day, time, tomorrow} = clock(service.now())
  const targets = service.data.jobs.filter(j => (id === null || j.id === id) && (enabled
    ? !j.enabled && j.checked && (!resumeOnly || j.suspended)
    : j.enabled || j.missedDay===day || (id!==null && j.suspended)))
  const ids = new Set(targets.map(j => j.id))
  if (ids.size) service.persist(s => {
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

export function savePlan(service,op,input) {
  const existing=service.data.jobs.find(j=>j.id===input.id)
  if (op==='retimeMany') {
    const {day,time}=clock(service.now())
    requireThat(input.confirmed===true && input.day===day && input.revision===service.revision &&
      validTime(input.time) && input.due===(input.time<=time),'时间或计划已变化，请重新预览。')
    requireThat(Array.isArray(input.ids) && input.ids.length,'请选择要修改的好友。')
    const ids=new Set(input.ids)
    const jobs=service.data.jobs.filter(j=>ids.has(j.id))
    requireThat(jobs.length===input.ids.length,'好友名单已变化，请重新预览。')
    const count=jobs.filter(j=>j.time!==input.time).length
    if (count) service.persist(s=>{
      for(const j of s.jobs) if(ids.has(j.id)) retime(j,input.time,day)
      s.jobs.sort((a,b)=>a.time.localeCompare(b.time))
    },{plansChanged:true})
    return count
  }
  if (op === 'save') {
    const target = existing || service.binding
    requireThat(target && target.id === input.id, '请先读取当前单聊。')
    const job = validate({ ...input, id: target.id, name: target.name })
    const {day,time} = clock(service.now())
    if (input.preview) requireThat(existing && input.preview.day===day && input.preview.revision===service.revision,
      '计划或日期已变化，请重新打开编辑。')
    const sameMessages = existing && existing.message===job.message && existing.rotation===job.rotation &&
      JSON.stringify(existing.alternatives)===JSON.stringify(job.alternatives)
    const sameContent = sameMessages && existing.skip===job.skip
    const retimed = sameContent && existing.time!==job.time
    const active = retimed && existing.enabled && existing.checked
    if (active && input.preview && job.time<=time) requireThat(input.preview.due===true,
      '已到新的发送时间，请核对补发提示后重新保存。')
    if (sameContent && !retimed) {
      service.binding = null
      return 'unchanged'
    }
    service.persist(s => {
      const index = s.jobs.findIndex(j => j.id===job.id)
      if (retimed) {
        // Preserve the original trial and all daily guards. Only a real
        // edit of an active plan can move tomorrow's start back to today.
        retime(s.jobs[index],job.time,day)
      } else {
        const plan = { ...job, enabled: false, start: '', checked: false,
          importedDay:existing?.importedDay, retryDay:existing?.retryDay, pendingDay:existing?.pendingDay, seenSent:existing?.seenSent,
          lastRun:existing?.lastRun, loginRequired:existing?.loginRequired }
        if(job.alternatives) plan.messageIndex=sameMessages ? existing.messageIndex??0 :
          job.rotation==='random' ? Math.floor(Math.random()*(job.alternatives.length+1)) : 0
        if (existing) s.jobs[index]=plan
        else s.jobs.push(plan)
      }
      s.jobs.sort((a,b) => a.time.localeCompare(b.time))
    }, {plansChanged:true})
    service.binding = null
    service.batch = null
    if (!retimed) return 'check'
    if (!active) return 'paused'
    if (service.data.days[job.id]===day || seenToday(existing,day)) return 'protected'
    if (service.data.loginHold) return 'login'
    return job.time<=time ? 'due' : 'scheduled'
  }
}
