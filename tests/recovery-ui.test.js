import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {CHAT} from '../src/chat.js'
import {start,standbyLoop} from '../src/main.js'
import {storage} from '../src/scheduler.js'

const day='2000-04-01',time=Date.parse(day+'T11:30:00+08:00')
const job={id:'0:1:11:22',name:'甲',message:'模拟问候',skip:false,time:'10:00',start:day,checked:true,enabled:true}
const other={...job,id:'0:1:11:99',name:'乙'}
const html=readFileSync(new URL('./chat.html',import.meta.url),'utf8')
function fixture(t,state) {
  const dir=mkdtempSync(join(tmpdir(),'shihuo-recovery-ui-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:200}))
  storage(dir).write({logs:[],days:{},...state})
  return dir
}
test('无头管理页统计及遗漏预览、取消和补发，复查新消息，待核对不计入完成',{timeout:50000},async t=>{
  const paused={...job,enabled:false,id:'0:1:11:33',name:'丙'}
  const uncertain={...job,id:'0:1:11:44',name:'丁',pendingDay:day}
  const dir=fixture(t,{jobs:[
    job,{...other,enabled:false,checked:false,missedDay:day,retryDay:day},paused,uncertain
  ],days:{[uncertain.id]:day}})
  const calls=[]
  const app=await start(dir,{headless:true,schedule:false,configure:async ctx=>{
    await ctx.clock.install({time:new Date(time)})
    ctx.on('console',m=>{if(/^(send|input):/.test(m.text())) calls.push(m.text())})
    await ctx.route('**/*',route=>route.request().url()===CHAT ?
      route.fulfill({contentType:'text/html',body:html.replace("if(mode==='skip')","if(current===ids[0])")}):route.abort())
  }})
  const p=app.panel
  try {
    p.setDefaultTimeout(10000)
    app.service.now=()=>time
    await p.reload()
    await p.locator('#send-missed:enabled').waitFor()
    assert.equal(await p.locator('#done').textContent(),'0')
    assert.equal(await p.locator('#scheduled').textContent(),'3')
    assert.equal(await p.locator('.stat.uncertain b').textContent(),'1')
    assert.equal(await p.locator('.stat.failed b').textContent(),'1')
    for(const width of [320,375,768,850,980,1176]) {
      await p.setViewportSize({width,height:900})
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'layout '+width)
      if(width===375 || width===1176) await p.screenshot({path:'test-results/recovery-'+width+'.png',fullPage:true})
    }
    await p.locator('#send-missed').click()
    assert.deepEqual(await p.locator('.recipient strong').allTextContents(),['甲','乙'])
    await p.locator('#abort').click()
    assert.deepEqual(calls,[])
    await p.locator('#send-missed').click()
    await p.locator('#send-missed:disabled').waitFor()
    await p.locator('#done').filter({hasText:'2'}).waitFor({timeout:16000})
    assert.deepEqual(calls,['input:模拟问候','send:0:1:11:22:模拟问候'])
    assert.equal(await p.locator('.stat.sent b').textContent(),'1')
    assert.equal(await p.locator('.stat.skip b').textContent(),'1')
    assert.equal(await p.locator('.stat.failed b').textContent(),'0')
    assert.equal(await p.locator('.stat.uncertain b').textContent(),'1')
    assert.equal(await p.locator('#completion').evaluate(el=>el.value/el.max),2/3)
    assert.ok(await p.locator('#send-missed').isDisabled())
    assert.deepEqual(app.service.status().jobs.map(j=>j.enabled),[true,false,false,true])
    assert.equal(await app.service.tick(),undefined)
  } finally {await app.context.close()}
})
test('无头管理页改时间，正常调度自动补发，转入待机后复查已聊并持久化去重',{timeout:55000},async t=>{
  const dir=fixture(t,{jobs:[{...job,time:'16:00'},{...other,time:'17:00',start:'2000-04-02'}]})
  const actions=[]
  let visits=0
  const configure=async ctx=>{
    await ctx.clock.setFixedTime(new Date(time))
    ctx.on('console',m=>{if(/^(send|input):/.test(m.text())) actions.push(m.text())})
    await ctx.route('**/*',route=>{
      if(route.request().url()!==CHAT) return route.abort()
      visits++
      return route.fulfill({contentType:'text/html',body:html.replace("if(mode==='skip')","if(current===ids[0])")})
    })
  }
  const app=await start(dir,{headless:true,configure})
  const p=app.panel
  const edit=name=>p.locator('.job').filter({hasText:name}).getByRole('button',{name:'编辑'}).click()
  try {
    app.service.now=()=>time
    p.setDefaultTimeout(9000)
    await p.reload()
    await edit('甲')
    await p.locator('#time').fill('13:00')
    assert.match(await p.locator('#hint').textContent(),/今天 13:00/)
    await p.locator('#time').fill('09:25')
    await p.locator('#skip').check()
    assert.match(await p.locator('#hint').textContent(),/重新试运行/)
    await p.locator('#skip').uncheck()
    assert.match(await p.locator('#hint').textContent(),/没发过才会补发/)
    assert.equal(await p.locator('#save').textContent(),'保存并补发')
    for(const width of [320,1176]) {
      await p.setViewportSize({width,height:850})
      assert.ok(await p.locator('#edit').evaluate(el=>el.scrollWidth<=el.clientWidth))
    }
    await p.locator('#edit').screenshot({path:'test-results/retime.png',animations:'disabled'})
    await p.locator('#cancel').click()
    assert.equal(app.service.data.jobs[0].time,'16:00')
    assert.deepEqual(actions,[])
    await edit('甲')
    await p.locator('#time').fill('09:25')
    await p.locator('#save').click()
    await p.locator('#edit').waitFor({state:'hidden'})
    // Exercise the actual panel timer, without calling tick or a manual send.
    await p.locator('.stat.sent b').filter({hasText:'1'}).waitFor({timeout:25000})
    assert.equal(visits,1)
    await edit('甲')
    await p.locator('#time').fill('08:00')
    assert.match(await p.locator('#hint').textContent(),/不会重复发送/)
    await p.locator('#cancel').click()
    await edit('乙')
    await p.locator('#time').fill('09:25')
    await p.locator('#save').click()
    await p.locator('#edit').waitFor({state:'hidden'})
    assert.ok(app.service.status().jobs[1].missed)
  } finally {await app.context.close();await app.closed}
  for(let i=0;i<2;i++) {
    const ctrl=new AbortController()
    await standbyLoop(dir,ctrl.signal,{configure,now:()=>time,wait:async()=>ctrl.abort()})
  }
  const saved=storage(dir,()=>time).load()
  assert.equal(visits,2)
  assert.deepEqual(actions,['input:模拟问候','send:0:1:11:22:模拟问候'])
  assert.deepEqual(saved.jobs.map(j=>j.lastRun?.kind),['sent','skip'])
  assert.ok(saved.jobs.every(j=>saved.days[j.id]===day && j.enabled && j.checked && !j.skip))
})

test('登录过期时只打开一次聊天页，错误账号不会恢复，原账号复核后跳过已聊',{timeout:40000},async t=>{
  const dir=fixture(t,{jobs:[job,other]})
  let mode='login',pages=0
  const actions=[]
  const configure=async ctx=>{
    await ctx.clock.setFixedTime(new Date(time))
    ctx.on('console',m=>{if(/^(send|input):/.test(m.text())) actions.push(m.text())})
    await ctx.route('**/*',route=>{
      if(route.request().url()!==CHAT)return route.abort()
      pages++
      const body=mode==='login'?'<div data-e2e="login-container">登录</div>':
        mode==='wrong'?html.replaceAll('0:1:11:','0:1:12:'):html.replace('<meta','<html data-mode="skip"><meta')
      return route.fulfill({contentType:'text/html',body})
    })
  }
  const ctrl=new AbortController()
  await standbyLoop(dir,ctrl.signal,{configure,now:()=>time,wait:async()=>ctrl.abort()})
  assert.equal(pages,1)
  assert.ok(storage(dir).load().loginHold)
  mode='wrong'
  const app=await start(dir,{headless:true,schedule:false,configure})
  try {
    app.service.now=()=>time
    await assert.rejects(app.service.action('recoverLogin',{day,confirmed:true}),/原计划/)
    assert.equal(await app.service.tick(),undefined)
    mode='valid'
    await app.service.action('recoverLogin',{day,confirmed:true})
    assert.equal((await app.service.tick()).kind,'skip')
    assert.equal((await app.service.tick()).kind,'skip')
    assert.deepEqual(actions,[])
  } finally {await app.context.close()}
})
test('待机断网时每次检查后释放 Edge，收到联网事件即重新核对，不等待退避到期',{timeout:45000},async t=>{
  const dir=fixture(t,{jobs:[{...job,skip:true}]})
  const ctrl=new AbortController()
  let now=time+45000,opened=0,closed=0,connected=false,service,wake
  const waits=[]
  await standbyLoop(dir,ctrl.signal,{
    now:()=>now,
    attach:(app,retry)=>{service=app;wake=retry},
    configure:async ctx=>{
      opened++
      ctx.on('close',()=>closed++)
      await ctx.clock.setFixedTime(new Date(now))
      await ctx.route('**/*',route=>{
        if(route.request().url()!==CHAT)return route.abort()
        if(!connected)return route.abort('internetdisconnected')
        return route.fulfill({contentType:'text/html',body:html.replace('<meta','<html data-mode="skip"><meta')})
      })
    },
    wait:async ms=>{
      assert.equal(opened,closed)
      waits.push(ms)
      if(connected){ctrl.abort();return}
      now+=ms
      if(waits.length===2) assert.deepEqual(waits,[15000,45000])
      if(waits.length===5) {
        assert.equal(opened,2)
        assert.equal(service.retryAfter,now)
      }
      if(waits.length===6) {
        assert.equal(opened,3)
        assert.ok(service.retryAfter>now)
        connected=true
        assert.equal(service.online(),true)
        wake()
      }
    }
  })
  assert.equal(opened,4)
  assert.equal(closed,4)
  assert.equal(storage(dir).load().jobs[0].lastRun.kind,'skip')
})

test('管理页同一轮定时检查连续处理两个到期计划',{timeout:35000},async t=>{
  const dir=fixture(t,{jobs:[job,other]})
  const app=await start(dir,{headless:true,configure:ctx=>ctx.route('**/*',r=>r.abort())})
  try {
    app.service.now=()=>time
    const calls=[]
    app.service.chat.process=async j=>{
      calls.push({id:j.id,at:performance.now()})
      return 'skip'
    }
    await app.panel.locator('.stat.skip b').filter({hasText:'2'}).waitFor({timeout:25000})
    assert.deepEqual(calls.map(c=>c.id),[job.id,other.id])
    assert.ok(calls[1].at-calls[0].at<5000)
  } finally { await app.context.close() }
})
