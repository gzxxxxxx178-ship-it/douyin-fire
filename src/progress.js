import {clock} from './scheduler.js'

// One outcome per saved plan. A trial, a batch duplicate or a truncated log
// must never turn a previous send into another send or a new skip.
export function progress(service) {
  const now=service.now()
  const {day,time}=clock(now)
  const {jobs,days}=service.data
  let enabled=0, sent=0, skip=0, failed=0, uncertain=0, waiting=0, legacy=0
  let login=false, next='', tomorrow=''
  for (const j of jobs) {
    const active=j.enabled && j.checked
    const locked=days[j.id]===day
    const due=active && j.start<=day && !locked
    const result=j.lastRun?.day===day ? j.lastRun.kind : null
    if (j.loginRequired) login=true
    if (active) {
      enabled++
      if (due && (!next || j.time<next)) next=j.time
      if (!tomorrow || j.time<tomorrow) tomorrow=j.time
    }
    if (service.sendingId===j.id) waiting++
    else if (locked && j.pendingDay===day) uncertain++
    else if (locked && result==='sent') sent++
    else if (locked && result==='skip') skip++
    else if (locked) legacy++
    else if (result==='error' || j.retryDay===day) failed++
    else if (due) waiting++
    else if (result==='skip') skip++
  }
  const total=sent+skip+failed+uncertain+waiting+legacy
  const offline=!!next && next<=time && now<service.retryAfter
  const problem=service.fault ? '调度停止' : login ? '需登录' : offline ? '待联网' :
    uncertain ? '待核对' : failed ? '有失败' : ''
  const color=problem ? 'red' : !enabled ? 'gray' : waiting || !total ? 'orange' : 'green'
  const state=problem || (color==='gray' ? jobs.length ? '全暂停' : '无计划' :
    color==='green' ? '已完成' : service.sendingId ? '执行中' : '待执行')
  const when=service.fault ? '已停止' : offline ? '联网后' :
    next ? next<=time ? '到期' : next : tomorrow ? '明日'+tomorrow : '无'
  return {color,state,total,sent,skip,failed,uncertain,waiting,legacy,when}
}

// The .NET Framework NotifyIcon.Text limit is 63 UTF-16 code units, including
// the mode header. Only this aggregate goes to the tray, never user text.
export function trayLine(service) {
  const s=progress(service)
  const extra=(s.uncertain?' 待核对'+s.uncertain:'')+(s.legacy?' 已处理'+s.legacy:'')
  let body='今日任务 '+s.total+' · '+s.state+'|已发送 '+s.sent+'  跳过 '+s.skip+
    '|失败 '+s.failed+'  待执行 '+s.waiting+extra+'|下次 '+s.when
  if (body.length>51) body='今日'+s.total+' '+s.state+'|发'+s.sent+' 跳'+s.skip+
    ' 败'+s.failed+' 待'+s.waiting+extra+'|下次 '+s.when
  if (body.length>51) body='今日'+s.total+' '+s.state+'|详情请打开管理页|下次 '+s.when
  return 'stats:'+s.color+':'+body
}

export function reporter(service,emit) {
  if (!emit) return ()=>{}
  let last=''
  return ()=>{
    const line=trayLine(service)
    if (line!==last) {
      last=line
      emit(line)
    }
  }
}
