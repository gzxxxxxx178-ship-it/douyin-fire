const $ = id => document.getElementById(id)
const icons = {
  power: 'M12 2v9M5.6 5.6a9 9 0 1 0 12.8 0',
  moon: 'M20 14A9 9 0 0 1 10 4a9 9 0 1 0 10 10Z',
  send: 'M21 3 3 10l8 3 3 8 7-18ZM11 13 21 3',
  check: 'M4 12l5 5L20 6',
  play: 'M6 4v16l13-8Z',
  pause: 'M8 5v14 M16 5v14',
  users: 'M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M12.5 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M16 4a4 4 0 0 1 0 7.5 M17 15a5 5 0 0 1 5 5v1',
  history: 'M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l3 2',
  chat: 'M21 12a9 9 0 0 1-13 8l-5 1 1-5a9 9 0 1 1 17-4 M8 12h.1 M12 12h.1 M16 12h.1',
  arrow: 'M5 12h14m-6-6 6 6-6 6', plus: 'M12 4v16 M4 12h16', x: 'M5 5l14 14M19 5 5 19',
  external: 'M14 3h7v7 M21 3 11 13 M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 11v5 M12 7.5v.1'
}
for (const icon of document.querySelectorAll('i[data-icon]')) {
  icon.innerHTML = '<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="' + icons[icon.dataset.icon] + '"/></svg>'
}
function element(tag, text, css = '') {
  const el = document.createElement(tag)
  el.className = css
  el.textContent = text
  return el
}
let timer, target, previous, editPreview, beijingTime
function notify(message) {
  clearTimeout(timer)
  $('toast').textContent = message
  $('toast').hidden = false
  timer = setTimeout(() => { $('toast').hidden = true }, 4800)
}
async function call(op, input) {
  const response = await window.shihuo(op, input)
  if (response.error) throw new Error(response.error)
  return op==='status' ? identify(response.value) : response.value
}
function handler(fn) {
  return async e => {
    e.preventDefault()
    try { await fn() }
    catch (err) {
      if ($('accounts').open) accountNote(err.message)
      else if ($('edit').open) {
        $('hint').textContent = err.message
        $('hint').className = 'error'
      } else notify(err.message)
    } finally { await refresh() }
  }
}
function ask(question, explain, label, fn) {
  $('question').textContent = question
  $('explain').textContent = explain
  $('yes').textContent = label
  $('yes').onclick = handler(async () => {
    $('confirm').close()
    await fn()
  })
  $('confirm').showModal()
}
$('no').onclick = () => $('confirm').close()
$('standby').onclick = () => ask('进入省内存待机？',
  '将关闭拾火专用浏览器的所有标签页，请先保存草稿。已启动的定时计划会继续运行。\n\n双击任务栏通知区域的拾火图标或重新打开 Shihuo.exe 即可恢复管理页。','进入待机',()=>call('standby'))
function button(title, css, fn, disabled) {
  const btn = element('button', title, css)
  btn.onclick = handler(fn)
  btn.disabled = disabled
  return btn
}
function sendOnce(j, day) {
  const dialog = $('once')
  const input = $('once-message')
  $('recipient').textContent = '发给「' + friendLabel(j) + '」'
  input.value = j.nextMessage
  $('once-title').textContent = j.retry ? '补发一次' : '发送一次'
  $('once-skip').checked = j.retry || j.skip
  $('once-skip').disabled = j.retry
  $('once-cancel').onclick = () => dialog.close()
  $('once-send').onclick = handler(async () => {
    if (!dialog.open) return
    if (!input.value.trim()) input.value = ''
    if (!input.reportValidity()) return
    const payload = {id:j.id, day, message:input.value, skip:$('once-skip').checked, confirmed:true}
    dialog.close()
    notify('正在核对会话，请勿操作任务标签页…')
    notify((await call('once',payload)).detail)
  })
  dialog.onclose = () => { input.value = '' }
  dialog.showModal()
}
function batchSummary(b) {
  if (b.sending) {
    const state = b.stopped ? '已停止' : b.running ? '发送中' : '本轮结束'
    return state + ' ' + b.completed + ' / ' + b.total + ' · 网页已显示 ' + b.sent +
      ' · 跳过 ' + b.skip + ' · 待核对 ' + b.uncertain + ' · 失败 ' + (b.failed-b.uncertain)
  }
  const prefix = b.running ? '正在检查 ' + (b.completed + 1) + ' / ' + b.total :
    (b.stopped?'已停止 · ':'')+'已检查 ' + b.completed + ' 位'
  return prefix + ' · 可发送 ' + b.ready + ' · 今日会跳过 ' + b.skip + ' · 失败 ' + b.failed
}
function countdown(jobs,missed=false) {
  const dialog = $('countdown')
  $('countdown-title').textContent=missed?'补发遗漏 · '+jobs.length+' 位':'全部发送一次'
  $('countdown-info').textContent=missed
    ? '仅检查下列已到期计划，包含发送前失败的任务。逐一核对今天的聊天记录，已发、结果不明或无法核对时不会发送。不会重启已暂停的计划。'
    : '将逐一检查所有已保存的单聊，包含暂停的计划。今天已发过、已处理或无法核对记录的不会发送。'
  $('recipients').replaceChildren(...jobs.map(j => {
    const row = element('div','','recipient')
    row.append(element('strong', friendLabel(j)), element('span',j.uncertain ? '结果待核对，跳过' :
      j.skipBatch ? '今日已处理，跳过' : j.nextMessage))
    return row
  }))
  return new Promise(resolve => {
    const start = Date.now()
    let left = 5
    $('remaining').textContent = '5 秒后开始'
    $('abort').onclick = () => dialog.close('cancel')
    dialog.returnValue = 'cancel'
    dialog.showModal()
    const timer = setInterval(() => {
      if (!dialog.open) return
      const elapsed = Date.now() - start
      if (elapsed > 10000 || elapsed < 0) return dialog.close('cancel')
      left = 5 - Math.floor(elapsed / 1000)
      if (left <= 0) dialog.close('start')
      else $('remaining').textContent = left + ' 秒后开始'
    }, 200)
    dialog.onclose = () => {
      clearInterval(timer)
      resolve(dialog.returnValue === 'start')
    }
  })
}
$('send-all').onclick = handler(async () => {
  const s = await call('status')
  if (s.busy || s.fault || !s.jobs.length || $('countdown').open) return
  if (!await countdown(s.jobs)) return notify('本轮发送已取消。')
  notify('正在逐一核对今天的发送记录…')
  notify(batchSummary(await call('sendAllOnce',{day:s.day,confirmed:true,revision:s.revision})))
})
$('send-missed').onclick=handler(async()=>{
  const s=await call('status')
  const jobs=s.jobs.filter(j=>j.missed)
  if (s.busy || s.fault || s.loginHold || !jobs.length || $('countdown').open)
    return notify('当前没有可补发的遗漏任务。')
  if (!await countdown(jobs,true)) return notify('已取消补发。')
  notify('正在复查今天的聊天记录…')
  notify(batchSummary(await call('sendMissed',{
    day:s.day,confirmed:true,ids:jobs.map(j=>j.id),revision:s.revision
  })))
})
$('recover-login').onclick=handler(async()=>{
  const s=await call('status')
  if (!s.loginHold || s.busy || s.fault) return
  ask('验证登录并恢复定时？','请先确认已登录原账号。验证通过后，只恢复仍处于启用状态的计划。今天已到期的计划会自动复查，已发过的跳过。','确认恢复',async()=>{
    await call('recoverLogin',{day:s.day,confirmed:true})
    notify('登录已验证，已恢复原有定时。')
  })
})
$('stop-batch').onclick = handler(async () => {
  await call('stopBatch')
  notify('已停止后续发送。已进入发送阶段的消息无法撤回。')
})
$('check-all').onclick = handler(async () => {
  $('check-all').disabled = true
  notify('正在逐一检查所有好友，不会发送消息。')
  notify(batchSummary(await call('checkAll')))
})
$('start-all').onclick = handler(async () => {
  const count = await call('startAll')
  notify('已启动 ' + count + ' 项定时计划，未通过试运行的保持暂停。')
})
$('pause-all').onclick = handler(async () => {
  const count = await call('pauseAll')
  notify('已暂停 ' + count + ' 项定时计划。')
})
function task(j, stateInfo, sending) {
  const {day,checking,loginHold}=stateInfo
  const busy=stateInfo.busy || stateInfo.fault
  const box = element('article','','job')
  const title = element('div','','row')
  title.append(element('strong', friendLabel(j)), element('time', j.time))
  const actions = element('div','','actions')
  const state = j.enabled ? stateInfo.paused?'账号暂停':loginHold?'待登录':j.next+'执行' :
    j.suspended?'统一暂停':j.missedDay===day?'定时失败':j.checked?'已暂停':'待试运行'
  const toggle = enabled => call('toggle', { id:j.id, enabled })
  title.insertBefore(element('span',state,'state' + (j.enabled ? ' live' : '')),title.lastChild)
  actions.append(
    button('试运行','soft',async () => {
      notify('正在检查会话，不会发送消息…')
      notify((await call('check',{id:j.id})).detail)
    }, busy),
    button('启动','primary', () =>
      ask('开启每日自动发送？', '好友 · ' + friendLabel(j) + '\n北京时间 · ' + j.time + '\n消息 · ' + j.nextMessage + rotationLabel(j) +
        '\n' + (j.skip ? '当天自己发过就跳过。' : '即使当天聊过也会发送。') +
        '\n\n若时间已过，从明天开始。启用后当天晚于计划时间重启会补发。抖音限制未经许可的自动私信，请确认已获平台许可和对方同意。', '确认启动',() => toggle(true)), busy || !j.checked || j.enabled),
    button(j.suspended?'保持暂停':!j.enabled && j.missedDay===day?'今天不补发':'暂停','plain',
      () => toggle(false), !j.enabled && !j.suspended && j.missedDay!==day),
    button(j.uncertain ? '待核对' : j.importedDay===day ? '今日保护' : j.today ? '今日已处理' : j.retry ? '补发一次' : '发送一次',
      'plain', () => sendOnce(j, day), busy || j.today || loginHold || stateInfo.paused),
    button('编辑','plain', () => edit(j,stateInfo),busy),
    button('删除','remove', () => ask('删除这项计划？','将停止给「'+friendLabel(j)+'」定时发送。已产生的记录将保留。','删除', () => call('remove',{id:j.id})),busy))
  const message = element('p',j.nextMessage,'message')
  if (j.alternatives) message.append(element('small',rotationLabel(j)))
  message.append(element('small',j.skip ? '当天已发则跳过' :
    j.enabled && j.verifyDay===day ? '今天查重，明起固定发送' : '每天固定发送'))
  box.append(title, message)
  const last = j.lastCheck
  if (checking === j.id) box.append(element('p',sending ? '正在检查并发送…' : '正在试运行…','result running'))
  else if (j.importedDay===day) box.append(element('p','新导入计划，今天不发送。请核对文案并试运行。','result running'))
  else if (j.uncertain) box.append(element('p','发送结果待核对，今天不会重发。','result failed'))
  else if (loginHold && j.enabled) box.append(element('p','登录验证通过后，恢复此计划。','result failed'))
  else if (j.resumedDay===day && j.missed) box.append(element('p','今天的时间已过，可用「补发遗漏」手动处理。','result running'))
  else if (j.retry) box.append(element('p','上次未进入发送阶段。补发会复查今天是否已发。','result failed'))
  else if (j.lastRun?.day===day && ['sent','skip'].includes(j.lastRun.kind)) box.append(element('p',
    j.lastRun.kind==='sent'?'今日已发送 · 网页已显示新消息':'今日已跳过 · 已有己方消息','result'))
  else if (last) box.append(element('p',last.day.slice(5) + ' ' + last.time + ' · ' + last.detail,'result ' + last.result))
  box.append(actions)
  return box
}
function log(entry) {
  const row = element('div','','event ' + entry.kind)
  const body = element('div','')
  body.append(element('b',entry.name), element('p',entry.detail), element('small', entry.day.slice(5)+'  '+entry.time))
  row.append(element('span','','dot'), body)
  return row
}
function overview(s) {
  const p=s.summary
  const done=p.sent+p.skip+p.legacy
  $('next').textContent=s.paused?'已暂停':p.when
  $('done').textContent=done
  $('scheduled').textContent=p.total
  $('completion').max=p.total||1
  $('completion').value=done
  $('completion').setAttribute('aria-valuetext',p.total?('共 '+p.total+' 项，已处理 '+done+' 项'):'今天暂无任务')
  const items=[['sent','已发送'],['skip','跳过'],['waiting','待执行'],['failed','失败'],['uncertain','待核对']]
  if (p.legacy) items.push(['legacy','旧记录'])
  $('totals').replaceChildren(...items.map(([key,title])=>{
    const item=element('div','','stat '+key+(p[key]?'':' zero'))
    item.append(element('span',title),element('b',p[key]))
    return item
  }))
  const count=s.jobs.filter(j=>j.missed).length
  $('send-missed').disabled=!count || s.paused || s.loginHold || s.fault || s.busy
  $('send-missed').querySelector('span').textContent=count?'补发遗漏（'+count+'）':'补发遗漏'
  $('send-missed').title='仅补发今日到期且未处理的计划和发送前失败的定时任务'
  $('login-hold').hidden=!s.loginHold
  $('recover-login').disabled=s.busy || s.fault
  $('network').hidden=!s.retryAt || s.loginHold || p.state!=='待联网'
  $('network').textContent='连接中断，预计 '+s.retryAt+' 重试。恢复联网后会提前检查。'
  $('backup-warning').hidden=!s.restored && !s.backupIssue
  $('backup-warning').textContent=s.restored
    ? '已从备份恢复计划。恢复时已暂停定时，今天不会重发。请核对计划并重新试运行。'
    : '计划已保存，自动备份未能更新。请检查本机磁盘和目录权限。'
}
function render(s) {
  beijingTime=s.time
  const stamp = JSON.stringify([s.revision,s.day,s.busy,s.fault,s.batch,s.checking,s.summary,s.retryAt,s.accounts])
  if (stamp === previous) return
  previous = stamp
  renderAccounts(s.accounts)
  overview(s)
  const date = new Date(s.day + 'T00:00:00Z')
  $('date').textContent = date.toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long',timeZone:'Asia/Shanghai'})
  $('clock').textContent = '北京时间  ' + s.time
  $('standby').hidden = !s.allowStandby
  if (s.hasUpdates && $('update-row').hidden) {
    $('update-row').hidden = false
    showUpdate('status')
  }
  if (s.hasStartup && $('startup-card').hidden) {
    $('startup-card').hidden = false
    updateStartup('status')
  }
  $('standby').disabled = s.busy || s.fault
  $('status').textContent = s.fault ? '已停止' : s.loginHold?'待登录':s.busy ? '处理中' :
    s.summary.state==='待联网'?'待联网':'本地运行'
  $('status').classList.toggle('bad',s.fault || s.loginHold || s.summary.state==='待联网')
  $('warning').hidden = !s.fault
  $('warning').textContent = '调度已停止，请检查本地磁盘或配置后重启。'
  $('total').textContent = s.jobs.length
  $('active').textContent = s.jobs.filter(j => j.enabled).length
  const eligible = s.jobs.filter(j => j.checked && !j.enabled).length
  $('batch').hidden = !s.jobs.length
  $('check-all').disabled = s.busy || s.fault
  const sending = !!(s.batch?.running && s.batch.sending)
  $('send-all').disabled = s.paused || s.busy || s.fault || s.loginHold
  $('send-all').hidden = sending
  $('stop-batch').hidden = !sending
  $('stop-batch').disabled = !!s.batch?.stopped
  $('start-all').disabled = s.busy || s.fault || !eligible
  $('pause-all').disabled = !s.jobs.some(j => j.enabled || j.missedDay===s.day)
  $('progress').textContent = s.batch ? batchSummary(s.batch) :
    '共 ' + s.jobs.length + ' 位 · 可启动 ' + eligible + ' 位 · 待检查 ' + s.jobs.filter(j => !j.checked).length + ' 位'
  $('empty').hidden = !!s.jobs.length
  $('nolog').hidden = !!s.logs.length
  latest=s
  renderJobs()
  renderToday(s)
  if ($('history').open) refreshHistory()
  $('logs').replaceChildren(...s.logs.map(log))
}
async function showUpdate(action) {
  const button=$('check-update'), info=$('update-info')
  if (button.disabled) return
  button.disabled=true
  info.textContent='正在检查新版…'
  try {
    const result=await call('updates',action)
    $('release').hidden=result.status!=='available'
    info.textContent=result.status==='available' ? '发现新版 v'+result.version :
      result.status==='current' ? '已是最新版 · 每天自动检查' : '暂时无法检查，请稍后重试'
  } catch { info.textContent='检查失败，不影响定时计划' }
  finally { button.disabled=false }
}
$('check-update').onclick=()=>showUpdate('check')
let startupBusy = false
async function updateStartup(action) {
  if (startupBusy) return
  startupBusy = true
  const toggle = $('startup'), info = $('startup-info'), fix = $('startup-fix')
  toggle.disabled = fix.disabled = true
  try {
    const state = await call('loginStartup',action)
    const enabled = state === 'on' || state === 'moved'
    const hints = {
      on:'已开启 · 登录 Windows 后进入省内存待机',
      off:'登录 Windows 后自动进入省内存待机',
      moved:'启动项指向其他目录。可更新到当前版本或关闭开关。',
      missing:'找不到 Shihuo-Standby.exe，请完整解压后重试。',
      conflict:'同名启动项不属于拾火，已保留原文件。请检查 Windows 启动文件夹。'
    }
    toggle.setAttribute('aria-checked',String(enabled))
    toggle.disabled = state === 'conflict'
    info.textContent = hints[state]
    info.classList.toggle('error', !['off','on'].includes(state))
    fix.hidden = state !== 'moved' && state !== 'conflict'
    fix.textContent = state === 'moved' ? '更新启动路径' : '重新检查'
    fix.onclick = ()=>updateStartup(state === 'moved' ? 'enable' : 'status')
    if (action === 'enable' && state === 'on') notify('已开启开机自启动，登录后将在托盘待机。')
    if (action === 'disable' && state === 'off') notify('已关闭开机自启动，当前计划继续运行。')
  } catch (err) {
    info.textContent = err.message
    info.classList.add('error')
    fix.hidden = false
    fix.textContent = '重新检查'
    fix.onclick = ()=>updateStartup('status')
  } finally {
    startupBusy = fix.disabled = false
  }
}
$('startup').onclick = ()=>updateStartup($('startup').getAttribute('aria-checked') === 'true' ? 'disable' : 'enable')
function editHint() {
  if (!editPreview) return
  const time=$('time').value
  const lines=extraLines()
  const changed=$('message').value.trim()!==target.message || $('skip').checked!==target.skip ||
    JSON.stringify(lines)!==JSON.stringify(target.alternatives||[]) ||
    (lines.length && $('rotation').value!==target.rotation)
  const due=time && time<=beijingTime
  editPreview.due=!!due
  let hint, label='保存计划'
  if (changed) hint='修改文案或跳过规则后，计划会暂停。请重新试运行并启动。'
  else if (!time || time===target.time) hint='只改时间会保留当前开关和试运行结果。'
  else if (!target.enabled) hint='保存后仍会暂停，不会自动补发。'
  else if (target.uncertain) hint='今天的发送结果待核对。改时间不会再次发送。'
  else if (target.skipBatch) hint='今天已处理或已发过，不会重复发送。明天按新时间执行。'
  else if (editPreview.loginHold) hint='验证登录后按新时间执行。若今天已到点，会先查重再补发。'
  else if (due) {
    hint='新时间已到。'+(target.skip ? '保存后会核对聊天记录' : '固定发送也会先查重')+'，确认今天没发过才会补发。'
    label='保存并补发'
  } else hint='今天 '+time+' 执行，已发过会跳过。明天起沿用原来的跳过规则。'
  $('hint').className=''
  $('hint').textContent=hint
  $('save').textContent=label
}
$('form').oninput=editHint
function edit(job,s) {
  target = job
  editPreview = job ? {day:s.day,revision:s.revision,loginHold:s.loginHold} : null
  $('form').reset()
  $('variants').open=!!job?.alternatives
  $('more').value=job?.alternatives?.join('\n')||''
  $('rotation').value=job?.rotation||'sequence'
  $('link').hidden = !!job
  $('heading').textContent = job ? '编辑计划' : '添加好友'
  $('who').textContent = job ? friendLabel(job) : '尚未选择好友'
  $('save').disabled = !job
  $('save').textContent = '保存计划'
  $('hint').textContent = '保存后计划将暂停，需要先试运行。'
  $('hint').className = ''
  if (job) {
    $('message').value = job.message
    $('time').value = job.time
    $('skip').checked = job.skip
    editHint()
  }
  $('edit').showModal()
}
$('add').onclick = () => edit()
$('close').onclick = $('cancel').onclick = () => $('edit').close()
$('login').onclick = $('open').onclick = $('connect').onclick = handler(() => call('open'))
$('bind').onclick = handler(async () => {
  target = null
  $('save').disabled = true
  $('who').textContent = '尚未选择好友'
  const current = await call('bind')
  const state = await call('status')
  if (state.jobs.some(j => j.id === current.id)) throw new Error('该好友已有计划，请直接编辑。')
  target = current
  $('who').textContent = target.name
  $('hint').className = ''
  $('hint').textContent = '请核对好友。保存后需要先试运行。'
  $('save').disabled = false
})
$('form').onsubmit = handler(async () => {
  if (!target) throw new Error('请先读取单聊。')
  const result=await call('save', {id:target.id, message:$('message').value, time:$('time').value,
    alternatives:extraLines(),rotation:$('rotation').value,
    skip:$('skip').checked, preview:editPreview})
  $('edit').close()
  notify({
    check:'计划已保存。请先试运行，不会发出消息。',
    unchanged:'计划没有变化。',
    paused:'时间已更新。计划保持暂停。',
    protected:'时间已更新。今天不会重复发送。',
    login:'时间已更新。请验证登录后恢复定时。',
    due:'已加入今天的补发队列。核对后可在执行记录中查看结果。',
    scheduled:'今天起按新时间执行，已发过会自动跳过。'
  }[result])
})
function extraLines() {
  return $('more').value.split('\n').map(line=>line.trim()).filter(Boolean)
}
function rotationLabel(j) {
  if (!j.alternatives) return ''
  return ' · '+(j.rotation==='random'?'随机':'顺序')+' '+((j.messageIndex??0)+1)+' / '+(j.alternatives.length+1)
}

let latest
function friendLabel(j) {
  return j.displayName || j.name
}
function identify(s) {
  const names=new Map()
  for (const j of s.jobs) {
    if (!names.has(j.name)) names.set(j.name,[])
    names.get(j.name).push(j)
  }
  for (const group of names.values()) if (group.length>1) {
    group.sort((a,b)=>a.id.localeCompare(b.id))
    group.forEach((j,i)=>{j.displayName=j.name+' · 同名 '+(i+1)})
  }
  return s
}
function filtered(s) {
  const q=$('search').value.trim().toLowerCase(), key=$('filter').value
  return s.jobs.filter(j=>j.name.toLowerCase().includes(q) &&
    (!key || (key==='enabled' ? j.enabled : key==='paused' ? !j.enabled :
      key==='unchecked' ? !j.checked : key==='failed' ? j.outcome==='failed' || j.lastCheck?.result==='failed' : j.outcome===key)))
}
function renderJobs() {
  const s=latest
  if (!s) return
  const rows=filtered(s)
  $('tools').hidden=!s.jobs.length
  $('retime').disabled=!rows.length || s.busy || s.fault
  $('matches').hidden=!$('search').value && !$('filter').value
  $('matches').textContent='匹配 '+rows.length+' / '+s.jobs.length+' 位 · 上方全局操作仍面向全部好友'
  $('jobs').replaceChildren(...rows.map(j=>task(j,s,!!(s.batch?.running && s.batch.sending))))
  if (!rows.length && s.jobs.length) $('jobs').append(element('p','没有符合条件的好友，请调整搜索或筛选。','empty'))
}
$('search').oninput=renderJobs
$('filter').onchange=renderJobs

$('retime').onclick=handler(async()=>{
  const s=await call('status'), rows=filtered(s)
  if (!rows.length || s.busy || s.fault) return
  const dialog=$('times'), field=$('new-time'), all=$('select-all'), apply=$('apply-times')
  field.value=''
  all.checked=false
  const options=rows.map(j=>{
    const label=element('label',''), input=element('input',''), note=element('small','')
    input.type='checkbox'
    label.append(input,element('span',friendLabel(j)),element('time',j.time),note)
    return {label,input,note,j}
  })
  $('choices').replaceChildren(...options.map(o=>o.label))
  let preview
  function update() {
    const time=field.value, due=time<=s.time, ids=[]
    let changed=0,catchup=0
    for(const {j,input,note} of options) {
      const active=j.enabled && j.checked && !j.skipBatch && j.time!==time
      note.textContent=!time?'':time===j.time?'时间不变':!j.enabled?'保持暂停':
        j.skipBatch?'今天不重发':s.loginHold?'等待登录验证':due?'保存后查重补发':'今天按新时间查重'
      note.className=time && active && due && !s.loginHold?'due':''
      if (!input.checked) continue
      ids.push(j.id)
      if (time && j.time!==time) changed++
      if (time && active && due && !s.loginHold) catchup++
    }
    all.checked=ids.length===rows.length
    all.indeterminate=!!ids.length && !all.checked
    preview={ids,day:s.day,revision:s.revision,time,due,confirmed:true}
    $('impact').textContent='已选 '+ids.length+' 位 · 修改 '+changed+' 项 · 到点查重 '+catchup+' 项'
    apply.disabled=!changed
    apply.textContent=catchup?'确认改时并补发':'确认修改'
  }
  $('choices').onchange=field.oninput=update
  all.onchange=()=>{for(const o of options) o.input.checked=all.checked;update()}
  $('cancel-times').onclick=()=>dialog.close()
  apply.onclick=handler(async()=>{
    if (!dialog.open || apply.disabled || !field.reportValidity()) return
    dialog.close()
    const count=await call('retimeMany',preview)
    notify('已修改 '+count+' 项计划的时间。')
  })
  update()
  dialog.showModal()
})

function switchView(issues) {
  $('issues').hidden=!issues
  $('timeline').hidden=issues
  $('timeline-tab').setAttribute('aria-pressed',String(!issues))
  $('issues-tab').setAttribute('aria-pressed',String(issues))
}
$('timeline-tab').onclick=()=>switchView(false)
$('issues-tab').onclick=()=>switchView(true)
function renderToday(s) {
  const titles={waiting:'待执行',sent:'已发送',skip:'已跳过',uncertain:'待核对',legacy:'已处理',failed:'失败'}
  const slots=[]
  for(const j of s.jobs) {
    if (!j.outcome) continue
    const actual=['sent','skip','failed','uncertain'].includes(j.outcome) && j.lastRun?.day===s.day && j.lastRun.time
    const row=element('div','','slot '+j.outcome)
    const title=actual?'实际':'计划'
    row.append(element('time',actual||j.time),element('span','','dot'),element('strong',friendLabel(j)),
      element('small',title+' · '+titles[j.outcome]))
    slots.push(row)
  }
  slots.sort((a,b)=>a.firstChild.textContent.localeCompare(b.firstChild.textContent))
  $('timeline').replaceChildren(...slots)
  if (!slots.length) $('timeline').append(element('p','今天暂无任务。启用计划后可在这里查看进度。'))
  const items=[]
  function issue(title,detail,label,run) {
    const row=element('div','','issue')
    row.append(element('b',title),element('p',detail))
    if (label) row.append(button(label,'soft',run,s.busy || s.fault))
    items.push(row)
  }
  const open=()=>call('open')
  if (s.fault) issue('调度已停止','请检查本机磁盘及配置，排除故障后重启。')
  if (s.loginHold) {
    issue('需重新登录','请在抖音登录原账号，再验证并恢复计划。','打开聊天登录',open)
    items.at(-1).append(button('验证并恢复','plain',()=>$('recover-login').click(),s.busy || s.fault))
  }
  if (s.retryAt) issue('等待联网','预计 '+s.retryAt+' 自动重试，恢复联网后可提前检查。')
  if (s.backupIssue) issue('备份失败','请检查目录权限和磁盘空间，下次保存时将重试。')
  if (s.restored) issue('计划已恢复','请核对文案并重新试运行，今天的保护仍然有效。')
  for(const j of s.jobs) {
    const check=async()=>notify((await call('check',{id:j.id})).detail)
    if (j.outcome==='uncertain') issue(friendLabel(j)+' · 待核对','请核对聊天和草稿。今天不会重发。','打开聊天核对',open)
    else if (j.outcome==='failed' && !j.loginRequired) {
      const retry=j.retry && !s.loginHold
      issue(friendLabel(j)+' · 执行失败',j.lastRun?.detail || '请检查登录、网络和草稿。',
        retry?'核对并补发':'重新试运行',retry?()=>sendOnce(j,s.day):check)
    } else if (j.lastCheck?.result==='failed') issue(friendLabel(j)+' · 试运行失败',j.lastCheck.detail,'重新试运行',check)
  }
  $('issue-count').textContent=items.length
  $('issue-count').classList.toggle('alert',!!items.length)
  $('issues').replaceChildren(...items)
  if (!items.length) $('issues').append(element('p','暂无需要处理的异常。'))
}

let inFlight, dirty = false
function refresh() {
  dirty = true
  if (!inFlight) {
    inFlight = (async () => {
      while (dirty) {
        dirty = false
        render(await call('status'))
      }
    })().finally(() => { inFlight = null })
  }
  return inFlight
}
let minuteTimer, calendarDay
function syncClock() {
  clearTimeout(minuteTimer)
  const now = Date.now()
  const stamp = new Date(now + 8 * 3600000).toISOString()
  beijingTime=stamp.slice(11,16)
  $('clock').textContent = '北京时间  ' + beijingTime
  if ($('edit').open) editHint()
  if (calendarDay !== stamp.slice(0,10)) {
    calendarDay = stamp.slice(0,10)
    refresh()
  }
  minuteTimer = setTimeout(syncClock, 60000 - now % 60000)
}
window.addEventListener('shihuo:change', () => {
  if (!document.hidden) refresh()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(minuteTimer)
  else {
    syncClock()
    refresh()
    if (!$('startup-card').hidden) updateStartup('status')
    if (!$('update-row').hidden) showUpdate('status')
  }
})
syncClock()
