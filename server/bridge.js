async function rpc(op,input){
  const res=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,input})})
  if(!res.ok)throw Error('请检查 SSH 隧道和登录状态。')
  const data=await res.json()
  if(data.error)throw Error(data.error)
  return data.value
}
window.shihuo=async(op,input)=>{
  try{
    if(op==='open'){await startScan();return {}}
    const value=await rpc(op,input)
    return {value}
  }catch(e){return {error:e.message}}
}
function renderAccounts({bound,traffic,login}){
  const mb=n=>(n/1048576).toFixed(2)+' MiB'
  $('usage').textContent=(bound?'身份已绑定':'首次使用请扫码验证')+' · 网页流量估算  今日 '+mb(traffic.today)+
    ' / 本月 '+mb(traffic.month)+' · 今日拦截 '+traffic.blocked+' 次'
  $('server-alert').textContent=[
    login?'扫码期间暂缓调度，最长两分钟。':'',
    traffic.warning?'本月流量估算已达到 '+traffic.limit+' MiB 预警值。':'',
    traffic.issue?'流量记录异常，计数可能不完整。':''
  ].filter(Boolean).join(' ')
}
let scanBusy=false,scanTimer
async function scanAction(op){
  if(scanBusy)return
  scanBusy=true
  const view=$('scan-view')
  $('scan-note').textContent='正在读取…'
  try{
    const value=await rpc(op)
    if(!view.open){await rpc('cancelLogin');return}
    if(op==='verify'){
      clearTimeout(scanTimer)
      $('shot').removeAttribute('src')
      $('scan-actions').hidden=true
      $('scan-note').textContent='验证成功。可选择一位好友，或直接关闭。'
      $('contacts').replaceChildren(...value.map(({name,index,suffix,list})=>
        button(name+' · 尾号 '+suffix,'plain',async()=>{
          await rpc('choose',{index,list})
          view.close()
          if(!$('edit').open)edit()
          $('bind').click()
        })))
    }else{
      $('shot').src='data:image/jpeg;base64,'+value
      $('shot').onload=()=>{const el=$('shot-box');el.scrollLeft=(el.scrollWidth-el.clientWidth)/2}
      $('scan-note').textContent='画面按需刷新。若二维码尚未出现，请稍候再刷新。'
    }
  }catch(e){$('scan-note').textContent=e.message}
  finally{scanBusy=false;refresh()}
}
async function startScan(){
  if($('scan-view').open || scanBusy)return
  $('contacts').replaceChildren()
  $('scan-actions').hidden=false
  $('scan-view').showModal()
  scanTimer=setTimeout(()=>$('scan-view').close(),120000)
  await scanAction('open')
}
document.getElementById('scan').onclick=startScan
document.getElementById('scan-close').onclick=()=>$('scan-view').close()
document.getElementById('reload-shot').onclick=()=>scanAction('picture')
document.getElementById('verify-owner').onclick=()=>scanAction('verify')
document.getElementById('scan-view').onclose=()=>{
  clearTimeout(scanTimer)
  $('shot').removeAttribute('src')
  $('contacts').replaceChildren()
  if(!scanBusy)rpc('cancelLogin').then(refresh).catch(()=>{})
}
window.addEventListener('DOMContentLoaded',()=>{
  $('export-plans').onclick=async()=>{
    try{
      const file=await rpc('exportPlans')
      const a=document.createElement('a')
      a.href=URL.createObjectURL(new Blob([JSON.stringify(file)],{type:'application/json'}))
      a.download='Shihuo-plans.json'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),5000)
      $('export-result').textContent='已请求下载，请保管好计划文件。'
    }catch(e){$('export-result').textContent=e.message}
  }
  setInterval(()=>{if(!document.hidden && !document.querySelector('dialog[open]'))refresh().catch(()=>notify('连接中断，请检查 SSH 隧道。'))},30000)
})
