import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright-core'
import {serve} from '../server/main.js'
import {launch,Traffic} from '../server/session.js'
import {CHAT} from '../src/chat.js'
import {Accounts} from '../src/accounts.js'
import {storage,clock} from '../src/scheduler.js'
import {createServer} from 'node:http'

const html=readFileSync(new URL('./chat.html',import.meta.url),'utf8')
const job={id:'0:1:11:22',name:'示例',message:'模拟',time:'00:00',enabled:true,checked:true,start:'2000-01-01',skip:false}
function tmp(t){
  const dir=mkdtempSync(join(tmpdir(),'shihuo-server-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:250}))
  return dir
}
async function fixture(t,jobs=[]){
  const dir=tmp(t)
  const f={dir,opens:0,live:0,html,events:[]}
  if(jobs.length){
    new Accounts(dir).bind('main','11')
    storage(dir).write({jobs,days:{},logs:[]})
  }
  f.start=async()=>{
    f.app=await serve(dir,{port:0,interval:0,alert:()=>{},browser:async folder=>{
      f.opens++
      const ctx=await launch(folder)
      f.live++
      ctx.once('close',()=>f.live--)
      ctx.on('console',m=>{
        const event=m.text().match(/^(input|send|height:\d+)(?:$|:)/)
        if(event)f.events.push(event[1])
      })
      await ctx.route('**/*',r=>r.request().url()===CHAT?r.fulfill({contentType:'text/html',body:f.html}):r.abort())
      return ctx
    }})
    f.url='http://127.0.0.1:'+f.app.port
    f.key=readFileSync(join(dir,'admin.key'),'utf8').trim()
    f.auth='Basic '+Buffer.from('admin:'+f.key).toString('base64')
  }
  f.post=(op,input,origin=f.url)=>fetch(f.url+'/api',{method:'POST',headers:{authorization:f.auth,origin,'content-type':'application/json'},body:JSON.stringify({op,input})})
  f.call=async(...args)=>(await f.post(...args)).json()
  await f.start()
  t.after(()=>f.app.close())
  return f
}

function partialHistory(scenario){
  return html+`<script>
    const scenario=${JSON.stringify(scenario)}
    const list=document.querySelector('section')
    list.replaceChildren()
    append('今天的示例',false,0,20)
    let loaded=false
    function renderHistory(){
      console.log('height:'+innerHeight)
      if(loaded || innerHeight<1400 || scenario==='incomplete')return
      if(scenario==='skip' && innerHeight<2000)return
      loaded=true
      if(scenario==='gap')list.replaceChildren()
      if(scenario==='skip')append('今天的己方示例',true,0,19)
      else append('更早的示例',false,86400000,18)
    }
    if(scenario==='lateGap')editor.addEventListener('input',()=>list.firstElementChild.remove())
    window.addEventListener('resize',renderHistory)
    renderHistory()
  </script>`
}
test('首屏只有今天的对方消息，扩大视口后试运行查到已聊，定时及重启均不输入',async t=>{
  const f=await fixture(t,[{...job,skip:true}])
  f.html=partialHistory('skip')
  const result=await f.call('check',{id:job.id})
  assert.equal(result.value.skipped,true)
  assert.equal(f.app.service.status().jobs[0].lastCheck.result,'skip')
  await f.app.tick()
  assert.equal(f.app.service.status().jobs[0].lastRun.kind,'skip')
  await f.app.close()
  await f.start()
  await f.app.tick()
  assert.equal(f.opens,1)
  assert.deepEqual([...new Set(f.events)],['height:720','height:1440','height:2160'])
})
test('首屏和旧记录同时保留，定时只处理一次',async t=>{
  const f=await fixture(t,[{...job,skip:true}])
  f.html=partialHistory('continuous')
  await f.app.tick()
  await f.app.tick()
  assert.equal(f.app.service.status().jobs[0].lastRun.kind,'sent')
  assert.deepEqual(f.events.filter(x=>!x.startsWith('height:')),['input','send'])
  assert.ok(!f.events.includes('height:2160'))
})
for(const [mode,reason] of [['gap',/不连续/],['incomplete',/昨天或更早/],['lateGap',/不连续/]]){
  test('记录不全时停止，并限制视口高度 · '+mode,async t=>{
    const f=await fixture(t,[{...job,skip:true}])
    f.html=partialHistory(mode)
    await f.app.tick()
    const {lastRun}=f.app.service.status().jobs[0]
    assert.equal(lastRun.kind,'error')
    assert.match(lastRun.detail,reason)
    assert.deepEqual(f.events.filter(x=>!x.startsWith('height:')),mode==='lateGap'?['input']:[])
    assert.ok(f.events.filter(x=>x.startsWith('height:')).every(x=>Number(x.slice(7))<=2160))
    if(mode==='incomplete')assert.ok(f.events.includes('height:2160'))
    assert.equal(f.live,0)
  })
}
test('回环管理页要求认证、同源、限定资源和单一身份，空闲零启动',async t=>{
  const f=await fixture(t)
  for(const path of ['/','/api','/bridge.js'])assert.equal((await fetch(f.url+path)).status,401)
  assert.equal((await f.post('status',{},'http://example.invalid')).status,403)
  assert.equal((await fetch(f.url+'/admin.key',{headers:{authorization:f.auth}})).status,404)
  assert.ok((await f.call('account',{op:'add'})).error)
  assert.ok((await f.call('startAll')).error)
  await f.app.tick()
  assert.equal(f.opens,0)
  assert.equal((await f.call('status')).value.accounts.bound,false)
})
test('流量按日和月切换，达到限额仅预警，重启计数保留',t=>{
  const dir=tmp(t)
  let time=Date.parse('2000-02-28T13:00:00Z')
  const a=new Traffic(dir,1,()=>time)
  a.add(1048576,2)
  a.flush()
  const b=new Traffic(dir,1,()=>time)
  assert.equal(b.status().blocked,2)
  time+=86400000
  assert.equal(b.status().today,0)
  assert.equal(b.status().warning,true)
  time+=86400000
  assert.equal(b.status().month,0)
})
test('浏览器保留普通请求，过滤影音、字体并统计实际加载',async t=>{
  const dir=tmp(t)
  const requests=[]
  const server=createServer((req,res)=>{requests.push(req.url);res.end('mock')})
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
  t.after(()=>server.close())
  const ctx=await launch(dir)
  try{
    const p=ctx.pages()[0],meter=new Traffic(dir,1)
    await meter.monitor(ctx,p,true)
    await p.goto('http://127.0.0.1:'+server.address().port)
    await p.evaluate(()=>Promise.allSettled(['/clip.mp4?x=1','/a.woff2','/keep.png'].map(u=>fetch(u))))
    await p.waitForTimeout(100)
    assert.ok(requests.includes('/keep.png'))
    assert.ok(!requests.some(u=>/mp4|woff/.test(u)))
    assert.ok(meter.status().today>0)
    assert.equal(meter.status().blocked,2)
  }finally{await ctx.close()}
})
test('定时单轮复用、错误身份拦截、重启保留锁和密钥',async t=>{
  const f=await fixture(t,[job,{...job,id:'0:1:11:99'}])
  await Promise.all([f.app.tick(),f.app.tick()])
  assert.equal(f.opens,1)
  assert.equal(f.live,0)
  assert.equal((await f.call('status')).value.summary.sent,2)
  const key=f.key
  await f.app.close()
  await f.start()
  assert.equal(key,f.key)
  await f.app.tick()
  assert.equal(f.opens,1)
  assert.equal(f.app.service.data.days[job.id],clock().day)
  f.html=html.replaceAll('0:1:11:','0:1:44:')
  await f.call('check',{id:job.id})
  assert.equal(f.app.service.data.loginHold,true)
  assert.equal(f.live,0)
})
test('手机管理页模拟扫码、身份核对、好友选择和试运行，关闭即释放',{timeout:80000},async t=>{
  const f=await fixture(t)
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,channel:process.platform==='win32'?'msedge':undefined})
  try{
    const p=await browser.newPage({httpCredentials:{username:'admin',password:f.key},viewport:{width:360,height:760}})
    p.setDefaultTimeout(14000)
    const errors=[]
    p.on('pageerror',e=>errors.push(e.message))
    await p.goto(f.url)
    await p.locator('#usage:not(:empty)').waitFor()
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await p.locator('#scan').click()
    await p.locator('#shot[src]').waitFor()
    assert.equal(f.live,1)
    await f.app.tick()
    assert.equal(f.opens,1)
    await p.locator('#verify-owner').click()
    await p.locator('#contacts button').last().click()
    await p.locator('#save:enabled').waitFor()
    assert.equal(f.live,0)
    await p.locator('#message').fill('模拟问候')
    await p.locator('#time').fill('12:00')
    await p.locator('#save').click()
    await p.locator('.job').waitFor()
    assert.equal(f.app.service.data.jobs[0].id,job.id)
    const check=await f.call('check',{id:job.id})
    assert.equal(check.value.kind,'check')
    assert.equal(f.live,0)
    assert.equal((await f.call('exportPlans')).value.jobs.length,1)
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
})
