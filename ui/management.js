// Shares the panel's main-frame bridge and text-only DOM helpers.
let historyRequest=0
async function refreshHistory() {
  const request=++historyRequest
  try {
    const {rows,totals,rate}=await call('history',{period:Number($('period').value)})
    if(request!==historyRequest || !$('history').open) return
    $('history-range').textContent=rows.at(-1).day+' 至 '+rows[0].day
    const fields=['sent','skip','failed','uncertain']
    const names=['已发送','跳过','失败','待核对']
    $('history-totals').replaceChildren(...fields.map((key,i)=>{
      const box=element('div','','stat '+key)
      box.append(element('span',names[i]),element('b',totals[key]))
      return box
    }))
    const total=Object.values(totals).reduce((a,b)=>a+b,0)
    $('history-note').textContent=total?'共执行 '+total+' 次 · 网页回显率 '+(rate===null?'暂无样本':rate+'%'):'这段时间暂无执行记录。'
    const peak=Math.max(1,...rows.map(row=>row.sent))
    $('daily').replaceChildren(...rows.map(row=>{
      const tr=element('tr','')
      tr.append(element('th',row.day.slice(5)))
      for(const key of fields) {
        const cell=element('td',row[key])
        if(key==='sent' && row.sent) {
          const bar=element('progress','')
          bar.max=peak
          bar.value=row.sent
          bar.setAttribute('aria-hidden','true')
          cell.append(bar)
        }
        tr.append(cell)
      }
      return tr
    }))
  } catch { $('history-note').textContent='无法读取统计，请重新打开。' }
}
$('history-open').onclick=()=>{
  $('history').showModal()
  refreshHistory()
}
$('period').onchange=refreshHistory
$('history-close').onclick=()=>$('history').close()

let importToken,selection=0
function resetImport() {
  selection++
  importToken=null
  $('plan-file').value=''
  $('import-list').replaceChildren()
  $('import-result').textContent=''
  $('import-plans').disabled=true
}
$('transfer-open').onclick=()=>{
  resetImport()
  $('transfer').showModal()
}
$('transfer-close').onclick=()=>$('transfer').close()
$('transfer').onclose=()=>{
  resetImport()
  call('cancelImport').catch(()=>{})
}
$('export-plans').onclick=async()=>{
  $('export-plans').disabled=true
  try {
    const result=await call('exportPlans')
    $('export-result').textContent='已导出 '+result.count+' 项至 %LOCALAPPDATA%\\Shihuo\\'+result.folder.replaceAll('/','\\')+'\\'+result.name
    $('show-exports').hidden=false
  } catch(err) { $('export-result').textContent=err.message }
  finally { $('export-plans').disabled=false }
}
$('show-exports').onclick=async()=>{
  try { await call('showExports') }
  catch(err) { $('export-result').textContent=err.message }
}
$('choose-file').onclick=()=>{
  resetImport()
  $('plan-file').click()
}
$('plan-file').onchange=async()=>{
  const file=$('plan-file').files[0]
  resetImport()
  const request=selection
  if (!file) return
  try {
    if (file.size>5*1024*1024) throw new Error('请选择 5 MiB 以内的文件。')
    const text=await file.text()
    if (request!==selection) return
    const result=await call('previewImport',{text})
    if (request!==selection) return
    importToken=result.token
    $('import-result').textContent='将新增 '+result.count+' 项 · 跳过本机已有 '+result.skipped+' 项'
    $('import-list').replaceChildren(...result.rows.map(row=>{
      const item=element('div','','row')
      item.append(element('span',row.name),element('small',row.time+' · '+row.messages+' 条 · '+(row.skip?'跳过':'新增')))
      return item
    }))
    $('import-plans').disabled=!result.count
  } catch(err) { if(request===selection) $('import-result').textContent=err.message }
}
$('import-plans').onclick=async()=>{
  if(!importToken) return
  const token=importToken
  resetImport()
  $('choose-file').disabled=true
  try {
    const count=await call('importPlans',{token,confirmed:true})
    $('search').value=''
    $('filter').value=''
    $('transfer').close()
    notify('已导入 '+count+' 项。请核对账号和文案，重新试运行。')
    await refresh()
    renderJobs()
  } catch(err) { $('import-result').textContent=err.message }
  finally { $('choose-file').disabled=false }
}
