import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Scheduler,storage,clock,NetworkUnavailable} from '../src/scheduler.js'
import {progress} from '../src/progress.js'
import {exportPlans} from '../src/migration.js'
import {start} from '../src/main.js'

const day='2000-04-01'
const job={id:'0:1:11:22',name:'示例',message:'第一句',time:'09:00',skip:true,enabled:true,checked:true,start:day,
  alternatives:['第二句'],rotation:'sequence',messageIndex:1}
const other={...job,id:'0:1:11:33',time:'10:00'}
function fixture(t,jobs=[job]) {
  const dir=mkdtempSync(join(tmpdir(),'shihuo-v08-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:150}))
  const f={dir,time:Date.parse(day+'T12:00:00+08:00'),chat:{process:assert.fail}}
  const now=()=>f.time
  storage(dir,now).write({jobs,days:{},logs:[]})
  f.boot=()=>new Scheduler(storage(dir,now),f.chat,now)
  f.app=f.boot()
  return f
}
const legacy=jobs=>JSON.stringify({jobs,days:{},logs:[{name:'不导入'}],loginHold:true})
const preview=(app,text)=>app.action('previewImport',{text})
const commit=(app,{token})=>app.action('importPlans',{token,confirmed:true})

test('迁移只导出计划，按会话编号合并，已有记录和锁保留，新项暂停并保护到次日',async t=>{
  const f=fixture(t), source=fixture(t,[{...job,message:'旧文案'},other])
  const data={...source.app.data,logs:[{detail:'隐私样例'}],history:{},loginHold:true,days:{[job.id]:day}}
  const {name}=exportPlans(source.dir,data)
  assert.notEqual(exportPlans(source.dir,data).name,name)
  const text=readFileSync(join(source.dir,'exports',name),'utf8')
  assert.doesNotMatch(text,/隐私样例|logs|days|loginHold|history|messageIndex|enabled|checked|start/)
  f.app.persist(s=>{s.days[job.id]=day;s.jobs[0].pendingDay=day})
  const before=f.app.revision, p=await preview(f.app,text)
  assert.equal(p.count,1)
  assert.equal(p.skipped,1)
  assert.equal(f.app.revision,before)
  assert.equal(await commit(f.app,p),1)
  await assert.rejects(commit(f.app,p))
  const reboot=f.boot(), [a,b]=reboot.status().jobs
  assert.ok(a.uncertain && a.enabled && a.message===job.message)
  assert.ok(b.today && !b.enabled && !b.checked && !b.uncertain)
  assert.deepEqual(b.alternatives,job.alternatives)
  assert.equal(b.nextMessage,job.message)
  assert.equal(progress(reboot).total,1)
  assert.equal(progress(reboot).legacy,0)
  assert.equal(await reboot.tick(),undefined)
  assert.equal((await reboot.action('sendAllOnce',{day,confirmed:true})).skip,2)
  await assert.rejects(reboot.action('once',{...other,day,confirmed:true}),/已处理/)
  f.time+=86400000
  assert.ok(!f.boot().status().jobs[1].today && !f.boot().status().jobs[1].enabled)
})

test('迁移拒绝无效、超限、未来版本、重复编号，取消及跨日或过期预览无改动',async t=>{
  const f=fixture(t,[]), app=f.app
  for(const text of ['{','null','x'.repeat(5242881),legacy([job,null]),legacy([job,job]),legacy([job,{...other,time:'99:99'}]),
    JSON.stringify({format:'shihuo-plans',version:2,jobs:[job]})]) await assert.rejects(preview(app,text))
  let p=await preview(app,legacy([job]))
  await app.action('cancelImport')
  await assert.rejects(commit(app,p))
  p=await preview(app,legacy([job]))
  f.time+=86400000
  await assert.rejects(commit(app,p))
  p=await preview(app,legacy([job]))
  app.persist(s=>{s.loginHold=true})
  await assert.rejects(commit(app,p))
  assert.equal(app.data.jobs.length,0)
  p=await preview(app,JSON.stringify({seq:1,jobs:[job]}))
  assert.equal(await commit(app,p),1)
  assert.ok(app.data.loginHold)
  assert.deepEqual(app.data.logs,[])
})

test('历史按执行次数统计，试运行、断网等待、重复拦截不计，结果替换预留项',async t=>{
  const f=fixture(t,[job,other]), app=f.app
  const totals=async()=> (await app.action('history')).totals
  f.chat.process=async()=> 'ready'
  await app.action('checkAll')
  f.chat.process=async()=>{throw new NetworkUnavailable()}
  await app.tick()
  app.online()
  assert.deepEqual(await totals(),{sent:0,skip:0,failed:0,uncertain:0})
  let interrupted
  f.chat.process=async(j,d,c,reserve)=>{
    if(j.id===other.id)return 'skip'
    reserve()
    interrupted=JSON.parse(readFileSync(join(f.dir,'state.json'),'utf8'))
    return 'sent'
  }
  await app.drain()
  assert.equal(interrupted.history[day].uncertain,1)
  assert.equal(interrupted.days[job.id],day)
  await app.action('sendAllOnce',{day,confirmed:true})
  assert.deepEqual(await totals(),{sent:1,skip:1,failed:0,uncertain:0})
  assert.deepEqual((await f.boot().action('history')).totals,await totals())
  assert.doesNotMatch(JSON.stringify(app.data.history),/示例|第一句|0:1:/)
  assert.doesNotMatch(readFileSync(join(f.dir,'backups','plans-1.json'),'utf8'),/history/)
})

test('失败和补发分别计数，锁后中断保留待核对，7 天和 30 天按北京时间滚动',async t=>{
  const f=fixture(t,[job,other]), app=f.app
  f.chat.process=async()=>{throw Error('mock')}
  await app.tick()
  f.chat.process=async(j,d,c,reserve)=>{
    reserve()
    if(j.id===other.id)throw Error('mock')
    return 'sent'
  }
  await app.action('once',{...job,day,confirmed:true})
  await app.tick()
  const report=await f.boot().action('history',{period:30})
  assert.deepEqual(report.totals,{sent:1,failed:1,uncertain:1,skip:0})
  assert.equal(report.rate,33.3)
  assert.equal(report.rows.length,30)
  f.time+=7*86400000
  assert.equal((await app.action('history')).rate,null)
  assert.equal((await app.action('history',{period:30})).rate,33.3)
  f.time+=23*86400000
  await app.tick()
  assert.equal((await app.action('history',{period:30})).rate,null)
  assert.deepEqual(app.data.history,{})
  assert.deepEqual(JSON.parse(readFileSync(join(f.dir,'state.json'),'utf8')).history,{})
})

test('统计独立于最近 50 条记录，连续跨日只保留最近 30 天',async t=>{
  const f=fixture(t)
  f.chat.process=async(j,d,c,reserve)=>{reserve();return 'sent'}
  for(let i=0;i<52;i++) {
    await f.app.tick()
    f.time+=86400000
  }
  f.time-=86400000
  assert.equal(f.app.data.logs.length,50)
  assert.equal(Object.keys(f.app.data.history).length,30)
  const report=await f.boot().action('history',{period:30})
  assert.equal(report.totals.sent,30)
  assert.equal(report.rows[0].day,clock(f.time).day)
  assert.equal((await f.app.action('history')).totals.sent,7)
})

test('无头管理页深色与系统切换、统计窗口、真实临时文件导出与导入确认',{timeout:55000},async t=>{
  const f=fixture(t)
  const launch=()=>start(f.dir,{headless:true,schedule:false,configure:ctx=>ctx.route('**/*',r=>r.abort())})
  let app=await launch()
  try {
    const p=app.panel
    p.setDefaultTimeout(7000)
    const click=id=>p.locator('#'+id).click()
    const theme=()=>p.locator('html').getAttribute('data-theme')
    await p.emulateMedia({colorScheme:'dark'})
    await p.locator('html[data-theme=dark]').waitFor()
    await p.locator('#theme').selectOption('light')
    assert.equal(await theme(),'light')
    await p.locator('#theme').selectOption('dark')
    await p.emulateMedia({colorScheme:'light'})
    await p.reload()
    assert.equal(await theme(),'dark')
    await click('history-open')
    await p.locator('#daily tr').first().waitFor()
    assert.equal(await p.locator('#daily tr').count(),7)
    await p.locator('#period').selectOption('30')
    await p.locator('#daily tr').nth(29).waitFor()
    await p.setViewportSize({width:320,height:800})
    assert.ok(await p.locator('#history').evaluate(e=>e.scrollWidth<=e.clientWidth))
    await p.setViewportSize({width:1176,height:860})
    await p.locator('#history').screenshot({path:'test-results/stats08.png'})
    await click('history-close')
    await click('transfer-open')
    await click('export-plans')
    await p.locator('#show-exports').waitFor()
    const files=readdirSync(join(f.dir,'exports'))
    assert.equal(files.length,1)
    await p.locator('#plan-file').setInputFiles(join(f.dir,'exports',files[0]))
    await p.locator('#import-result').filter({hasText:'跳过本机已有 1 项'}).waitFor()
    assert.ok(await p.locator('#import-plans').isDisabled())
    const file={name:'mock.json',mimeType:'application/json',buffer:Buffer.from(legacy([other]))}
    await p.locator('#plan-file').setInputFiles(file)
    await p.locator('#import-plans:enabled').waitFor()
    for(const width of [320,375,768,920,1024,1176]) {
      await p.setViewportSize({width,height:860})
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'layout '+width)
      assert.ok(await p.locator('#transfer').evaluate(e=>e.scrollWidth<=e.clientWidth),'dialog '+width)
    }
    await p.locator('#transfer').screenshot({path:'test-results/transfer08.png'})
    await click('transfer-close')
    assert.equal(app.service.data.jobs.length,1)
    await click('transfer-open')
    await p.locator('#plan-file').setInputFiles(file)
    await click('import-plans')
    await p.locator('.job').nth(1).waitFor()
    assert.equal(app.service.status().jobs[1].enabled,false)
    await app.context.close()
    await app.closed
    app=await launch()
    assert.equal(await app.panel.locator('#theme').inputValue(),'dark')
    await app.panel.locator('#theme').selectOption('system')
    await app.panel.emulateMedia({colorScheme:'light'})
    await app.panel.locator('html[data-theme=light]').waitFor()
  } finally {await app.context.close()}
})

test('导入主配置写入失败不留下半套计划，不清除已有记录',async t=>{
  const f=fixture(t)
  const p=await preview(f.app,legacy([other]))
  const before=structuredClone(f.app.data)
  f.app.store.write=()=>{throw Error('mock storage')}
  await assert.rejects(commit(f.app,p),/写入失败/)
  assert.ok(f.app.fault)
  assert.deepEqual(f.app.data,before)
  assert.deepEqual(f.boot().data,before)
})
