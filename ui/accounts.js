function accountNote(text) {
  $('account-note').textContent=text
  if(text) $('account-note').scrollIntoView({block:'nearest'})
}
function changeAccount(a) {
  ask('切换到「'+a.name+'」？','将关闭当前专用窗口和未保存的草稿。'+
    (latest.accounts.multi?'已启用的账号仍会后台运行。':'只有目标账号会参与调度。')+'已到期的计划可能立即执行。',
    '确认切换',()=>call('account',{op:'switch',id:a.id,confirmed:true}))
}
function editAccount(a,purge=false) {
  const dialog=$('account-edit')
  $('account-heading').textContent=purge?'永久清除账号资料':a?'修改账号':'添加账号'
  $('account-help').textContent=purge?'将永久删除「'+a.name+'」在拾火中的登录、计划、备份、导出及统计。输入完整备注确认。':
    a?'修改备注不会改变登录身份。':'新账号默认暂停。添加后切换到该账号，登录并验证身份。'
  $('account-error').textContent=''
  $('alias').value=purge?'':a?.name||''
  $('palette').value=a?.color||'blue'
  $('account-palette').hidden=purge
  const save=$('account-save')
  save.textContent=purge?'永久清除':'保存'
  save.onclick=async()=>{
    save.disabled=true
    try {
      await call('account',{op:purge?'purge':a?'rename':'add',id:a?.id,name:$('alias').value.trim(),
        color:$('palette').value,confirmed:purge})
      dialog.close()
      accountNote(a?'':'已添加，请切换到新账号登录。')
      await refresh()
    }catch(e){$('account-error').textContent=e.message}
    finally{save.disabled=false}
  }
  dialog.showModal()
}
function renderAccounts({rows,current,multi,total}) {
  const picker=$('account-select'), me=rows.find(a=>a.id===current)
  picker.replaceChildren(...rows.filter(a=>!a.archived).map(a=>new Option(a.name,a.id,false,a===me)))
  picker.disabled=picker.options.length===1
  picker.onchange=()=>{
    const a=rows.find(r=>r.id===picker.value)
    picker.value=current
    if(a!==me)changeAccount(a)
  }
  $('account-color').className='swatch '+me.color
  $('account-state').textContent=(multi?'多账号后台':'仅当前账号')+
    (!me.bound && current!=='main'?' · 请登录并验证':me.paused?' · 账号已暂停':'')+
    (rows.some(a=>a!==me && !a.archived && (!a.summary || a.summary.color==='red'))?' · 其他账号需处理':'')
  $('account-open').onclick=()=>{accountNote('');$('accounts').showModal()}
  $('account-close').onclick=()=>$('accounts').close()
  $('account-cancel').onclick=()=>$('account-edit').close()
  $('account-new').disabled=!rows[0].bound
  $('account-new').onclick=()=>editAccount()
  const mode=$('account-mode')
  mode.textContent=multi?'改为仅当前账号':'开启多账号后台'
  mode.disabled=!me.bound || (!multi && rows.length<2)
  mode.onclick=()=>ask(mode.textContent+'？',multi?'其他账号将停止调度，保留计划开关。':
    '所有已验证且未暂停的账号将按顺序运行。今天已到期的计划可能立即执行。','确认更改',
    ()=>call('account',{op:'mode',value:!multi,confirmed:true}))
  const counts=s=>'已发送 '+s.sent+' · 跳过 '+s.skip+' · 待执行 '+s.waiting+' · 失败 '+s.failed+' · 待核对 '+s.uncertain
  $('account-total').textContent='今日合计（含暂停账号） · '+counts(total)
  $('account-list').replaceChildren(...rows.map(a=>{
    const box=element('article',''), title=element('strong',a.name+(a===me?' · 当前':''))
    title.prepend(element('span','','swatch '+a.color))
    const actions=element('div','','actions')
    const run=(op,value)=>call('account',{op,value,id:a.id})
    const add=(text,fn,css='plain')=>actions.append(button(text,css,fn))
    box.append(title)
    if(a.archived){
      box.append(element('p','已移除 · 资料仍保留在本机'))
      add('恢复账号',()=>run('archive',false))
      add('清除资料',()=>editAccount(a,true))
    }else{
      const state=!a.summary?'配置异常':a.paused?'账号已暂停':a.active?a.summary.state:'未参与调度'
      box.append(element('p',(a.bound?'已绑定':'未验证')+' · '+state+(a.summary?' · '+a.jobs+' 项计划 · '+counts(a.summary):'')))
      if(a===me){
        add('打开聊天登录',()=>call('open'))
        add('验证身份',async()=>{
          accountNote('正在核对最近单聊…')
          await run('verify')
          accountNote('身份已验证。'+(a.paused?'确认计划后可启用账号。':''))
        },'soft')
      }else if(a.summary)add('切换账号',()=>changeAccount(a),'soft')
      add('修改备注',()=>editAccount(a))
      if(a.bound || a.id==='main'){
        if(a.paused)add('启用账号',()=>ask('启用「'+a.name+'」？','参与调度时将复查今天已到期的计划。','确认启用',()=>run('pause',false)))
        else add('暂停账号',()=>run('pause',true))
      }
      if(a!==me && a.id!=='main')add('移除账号',()=>ask('移除「'+a.name+'」？','停止调度并保留本机资料，之后可恢复。','确认移除',()=>run('archive',true)))
    }
    box.append(actions)
    return box
  }))
}
