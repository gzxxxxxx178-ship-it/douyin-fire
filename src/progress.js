import {clock} from './domain.js'

// One outcome per saved plan. A trial, a batch duplicate or a truncated log
// must never turn a previous send into another send or a new skip.
export function progress(service, rows) {
  const now=service.now()
  const {day,time}=clock(now)
  const {jobs,days}=service.data
  let enabled=0
  const counts={sent:0,skip:0,failed:0,uncertain:0,waiting:0,legacy:0}
  let login=!!service.data.loginHold, next='', tomorrow=''
  for (const [index,j] of jobs.entries()) {
    const active=j.enabled && j.checked
    const locked=days[j.id]===day
    const result=j.lastRun?.day===day ? j.lastRun.kind : null
    const due=active && j.start<=day && !locked && !(result==='skip' && j.skip)
    if (j.loginRequired) login=true
    if (active) {
      enabled++
      if (due && (!next || j.time<next)) next=j.time
      if (!tomorrow || j.time<tomorrow) tomorrow=j.time
    }
    let outcome=''
    if (service.sendingId===j.id) outcome='waiting'
    else if (locked && j.pendingDay===day) outcome='uncertain'
    else if (locked && j.importedDay===day) outcome=''
    else if (locked) outcome=result==='sent' || result==='skip' ? result : 'legacy'
    else if (result==='error' || j.retryDay===day) outcome='failed'
    else if (due) outcome='waiting'
    else if (result==='skip') outcome='skip'
    if (rows) rows[index].outcome=outcome
    if (outcome) counts[outcome]++
  }
  const {sent,skip,failed,uncertain,waiting,legacy}=counts
  const total=sent+skip+failed+uncertain+waiting+legacy
  const offline=!!next && next<=time && now<service.retryAfter
  const problem=service.fault ? '调度停止' : login ? '需登录' : offline ? '待联网' :
    uncertain ? '待核对' : failed ? '有失败' : ''
  const color=problem ? 'red' : !enabled ? 'gray' : waiting || !total ? 'orange' : 'green'
  const state=problem || (color==='gray' ? jobs.length ? '全暂停' : '无计划' :
    color==='green' ? '已完成' : service.sendingId ? '执行中' : '待执行')
  const when=service.fault ? '已停止' : service.data.loginHold ? '验证后' : offline ? '联网后' :
    next ? next<=time ? '到期' : next : tomorrow ? '明日'+tomorrow : '无'
  return {color,state,total,sent,skip,failed,uncertain,waiting,legacy,when}
}

// The launcher reserves 12 UTF-16 units for the usual heading and newline.
// For very large counts it can shorten the heading to "拾火\n" (60 left).
export function formatProgress(s) {
  const groups=[['已发送',s.sent],['跳过',s.skip],['待执行',s.waiting],['失败',s.failed]]
  if (s.uncertain) groups.push(['待核对',s.uncertain])
  if (s.legacy) groups.push(['已处理',s.legacy])
  const title='今日任务 '+s.total
  const important=['需登录','调度停止','待联网','执行中'].includes(s.state)
  const headline=title+' · '+s.state
  const compact=important ? headline : title
  function layout(heading,space,items=groups,budget=51) {
    const lines=[heading]
    const widths=[]
    for(let i=0;i<items.length;i+=2) {
      const pair=items.slice(i,i+2).map(([name,count])=>name+space+count)
      if (pair.length===2) widths.push(String(items[i][1]).length)
      lines.push(pair.join('　'))
    }
    lines.push('下次'+space+s.when)
    // A figure space is one digit wide. Keep the gap if padding won't fit.
    const widest=Math.max(0,...widths)
    const padding=widths.map(n=>'\u2007'.repeat(widest-n))
    if (lines.join('|').length+padding.join('').length<=budget) {
      padding.forEach((pad,i)=>{lines[i+1]=lines[i+1].replace('　',pad+'　')})
    }
    return lines.join('|')
  }
  const full=layout(headline,' ')
  if (full.length<=51) return full
  const spaced=layout(compact,' ')
  if (spaced.length<=51) return spaced
  const dense=layout(compact,'')
  if (dense.length<=51) return dense

  const nonzero=groups.filter(([,n])=>n>0)
  const shortTitle='今日'+s.total+(important ? ' '+s.state : '')
  const details=layout(shortTitle,'',nonzero,60)
  if (details.length<=60) return details
  // Even with very large lists, never slice a label, number or time in half.
  let priority=nonzero
  for (const omit of ['已处理','跳过','已发送']) {
    priority=priority.filter(([name])=>name!==omit)
    const essential=layout(shortTitle+'…','',priority,60)
    if (essential.length<=60) return essential
  }
  return shortTitle+'|详情请打开管理页|下次 '+s.when
}

export function trayLine(service) {
  const s=progress(service)
  return 'stats:'+s.color+':'+formatProgress(s)
}

export function reporter(service,emit,controls=false) {
  if (!emit) return ()=>{}
  let last='',previous=''
  return ()=>{
    const summary=progress(service)
    const line='stats:'+summary.color+':'+formatProgress(summary)
    if (line!==last) {
      last=line
      emit(line)
    }
    if (!controls) return
    const {jobs,loginHold,restoredDay}=service.data
    const flags=[jobs.some(j=>j.enabled),jobs.some(j=>j.suspended && j.checked) && !service.busy,
      service.retryAfter>service.now(),loginHold,service.fault,service.store.backupIssue,
      restoredDay===clock(service.now()).day].map(v=>v?'1':'0').join('')
    const command='controls:'+flags+':'+summary.failed+':'+summary.uncertain
    if (command!==previous) {
      previous=command
      emit(command)
    }
  }
}
