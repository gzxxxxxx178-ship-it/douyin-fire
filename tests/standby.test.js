import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {PassThrough} from 'node:stream'
import {start,standbyLoop} from '../src/main.js'
import {claimProfile,runDesktop} from '../src/desktop.js'
import {CHAT} from '../src/chat.js'
import {clock,storage} from '../src/scheduler.js'

const html = readFileSync(new URL('./chat.html',import.meta.url),'utf8')
const job = {name:'测试好友',id:'0:1:11:22',message:'模拟问候',time:'00:00',
  enabled:true,checked:true,start:'2000-01-01',skip:true}
function fixture(t,jobs=[]) {
  const dir=mkdtempSync(join(tmpdir(),'shihuo-standby-'))
  storage(dir).write({jobs,days:{},logs:[]})
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:200}))
  return dir
}
test('拾火专用 Edge 启动时禁用 Windows 标签页集成，关闭额外标签后仍可待机',async t=>{
  const dir=fixture(t)
  const {context,panel,closed}=await start(dir,{headless:true,schedule:false,allowStandby:true})
  try {
    const tab=await context.newPage()
    await tab.goto('edge://version',{waitUntil:'domcontentloaded'})
    const command=await tab.locator('#command_line').innerText()
    const disabled=[...command.matchAll(/--disable-features=([^\s"]+)/g)].flatMap(m=>m[1].split(','))
    assert.ok(disabled.includes('msWindowTabManagerPublic'))
    await tab.close()
    await panel.locator('#standby').click()
    await panel.locator('#yes').click()
    assert.equal(await closed,true)
    assert.equal(context.pages().length,0)
  } finally { await context.close() }
})
test('待机没有到期任务时不启动浏览器，按分钟唤醒',async t=>{
  const dir=fixture(t,[{...job,enabled:false}])
  const controller=new AbortController()
  let launched=0,delayMs
  await standbyLoop(dir,controller.signal,{
    now:()=>Date.parse('2000-03-15T01:01:19Z'),
    configure:async()=>{launched++},
    wait:async ms=>{delayMs=ms;controller.abort()}
  })
  assert.equal(launched,0)
  assert.equal(delayMs,41000)
})
test('待机到点使用一个浏览器，处理两个模拟会话后退出，重启后不重复',async t=>{
  const dir=fixture(t,[job,{...job,id:'0:1:11:99',name:'另一个好友'}])
  const actions=[]
  let launches=0,closed=0
  for(let i=0;i<2;i++){
    const controller=new AbortController()
    await standbyLoop(dir,controller.signal,{
      configure:async ctx=>{
        launches++
        ctx.on('close',()=>closed++)
        ctx.on('console',m=>{if(m.text().startsWith('send:'))actions.push(m.text())})
        await ctx.route('**/*',route=>route.request().url()===CHAT ?
          route.fulfill({contentType:'text/html',body:html}):route.abort())
      },
      wait:async()=>controller.abort()
    })
  }
  assert.equal(launches,1)
  assert.equal(closed,1)
  assert.deepEqual(actions,['send:0:1:11:22:模拟问候','send:0:1:11:99:模拟问候'])
  assert.equal(storage(dir).load().days[job.id],clock().day)
})
test('待机浏览器启动失败后会记录异常并暂停，不会反复拉起',async t=>{
  const dir=fixture(t,[job])
  const controller=new AbortController()
  await standbyLoop(dir,controller.signal,{
    configure:async()=>{throw Error('mock startup error')},
    wait:async()=>controller.abort()
  })
  const data=storage(dir).load()
  assert.equal(data.jobs[0].enabled,false)
  assert.equal(data.logs[0].kind,'error')
})
for (const [login,offline] of [['11:00',false],['11:30',false],['11:30',true]]) {
  test('10:00 计划，'+login+' 启动待机'+(offline?'先断网再恢复':'')+'，补发一次并跳过已聊好友', {timeout:45000},async t=>{
    const day='2030-04-18'
    let now=Date.parse(day+'T'+login+':00+08:00')
    const planned={...job,time:'10:00',start:day}
    const dir=fixture(t,[planned,{...planned,id:'0:1:11:99',name:'已聊好友'}])
    const store=storage(dir),sent=[]
    let connected=!offline, launches=0
    async function configure(ctx) {
      launches++
      await ctx.clock.setFixedTime(new Date(now))
      ctx.on('console',m=>{if (m.text().startsWith('send:')) sent.push(m.text())})
      let pageNumber=0
      await ctx.route('**/*',route=>{
        if (route.request().url()!==CHAT) return route.abort()
        if (!connected) return route.abort('internetdisconnected')
        const body=pageNumber++===0?html:html.replace('<!doctype html>','<!doctype html><html data-mode="skip">')
        return route.fulfill({contentType:'text/html',body})
      })
    }
    for (let i=0;i<2;i++) {
      const controller=new AbortController()
      await standbyLoop(dir,controller.signal,{configure,now:()=>now,wait:async ms=>{
        if (!connected) {
          assert.equal(sent.length,0)
          assert.equal(store.load().logs[0].kind,'deferred')
          assert.ok(store.load().jobs.every(j=>j.enabled && j.checked))
          assert.deepEqual(store.load().days,{})
          now+=ms
          connected=true
        } else controller.abort()
      }})
    }
    assert.equal(launches,offline?2:1)
    assert.deepEqual(sent,['send:0:1:11:22:模拟问候'])
    assert.deepEqual(store.load().logs.slice(0,2).map(l=>l.kind),['skip','sent'])
    assert.ok(store.load().jobs.every(j=>store.load().days[j.id]===day))
  })
}
test('关闭管理页后保留到期任务，待机执行模拟会话一次再从托盘退出',{timeout:60000},async t=>{
  const dir=fixture(t,[job])
  const input=new PassThrough(), sent=[]
  const done=runDesktop(dir,{headless:true,trayInput:input,start:(dir,o)=>start(dir,{...o,schedule:false}),
    onPanel:app=>app.panel.close().catch(()=>{}), configure:async ctx=>{
      ctx.on('console',m=>{if(m.text().startsWith('send:')) sent.push(m.text())})
      await ctx.route('**/*',route=>route.request().url()===CHAT ?
        route.fulfill({contentType:'text/html',body:html}):route.abort())
    },standbyLoop:(dir,signal,o)=>standbyLoop(dir,signal,{...o,wait:async()=>input.write('exit\n')})})
  await done
  assert.equal(sent.length,1)
  assert.equal(storage(dir).load().days[job.id],clock().day)
})
test('模拟登录过期后验证并恢复，强制去重补发，检查新版和断网提示',{timeout:45000},async t=>{
  const dir=fixture(t,[job]), alerts=[], sent=[]
  let expired=true
  const app=await start(dir,{schedule:false,headless:true,alert:kind=>alerts.push(kind),
    startup:async()=>'off',updater:{status:async()=>({status:'available',version:'9.9.9'}),
      check:async()=>({status:'offline'})},
    configure:async ctx=>{
      ctx.on('console',m=>{if(m.text().startsWith('send:')) sent.push(m.text())})
      await ctx.route('**/*',route=>route.request().url()===CHAT ?
        route.fulfill({contentType:'text/html',body:expired?'<button data-e2e="login-button">登录抖音</button>':html}):route.abort())
    }})
  const p=app.panel
  try {
    p.setDefaultTimeout(8000)
    await p.locator('#release').waitFor()
    assert.match(await p.locator('#update-info').innerText(),/9.9.9/)
    await p.locator('#check-update').click()
    await p.getByText('暂时无法检查，请稍后重试').waitFor()
    assert.equal((await app.service.tick()).kind,'error')
    assert.deepEqual(alerts,['login'])
    assert.equal(sent.length,0)
    assert.equal(app.service.status().loginHold,true)
    await p.locator('#recover-login').click()
    await p.locator('#yes').click()
    await p.locator('#toast').filter({hasText:'重新登录'}).waitFor()
    assert.equal(app.service.status().loginHold,true)
    expired=false
    await p.locator('#recover-login').click()
    await p.locator('#yes').click()
    await p.locator('#login-hold').waitFor({state:'hidden'})
    assert.equal(app.service.status().loginHold,false)
    assert.equal(sent.length,0)
    await app.service.tick()
    await p.locator('.event.sent').waitFor()
    assert.equal(sent.length,1)
    assert.equal((await app.service.action('sendAllOnce',{day:clock().day,confirmed:true})).skip,1)
    assert.equal(sent.length,1)
    assert.equal(app.service.status().jobs[0].enabled,true)
  } finally {await app.context.close()}
})
test('同一资料目录只有一个实例，再次启动触发唤醒',async t=>{
  const dir=fixture(t)
  const wake=Promise.withResolvers()
  const listener=await claimProfile(dir,wake.resolve)
  try {
    assert.equal(await claimProfile(dir,()=>{}),null)
    await wake.promise
  }finally {listener.close()}
})
test('托盘待机重复启动保持后台，唤醒后退出会关闭管理页并释放实例', {timeout:30000}, async t=>{
  const dir=fixture(t)
  const input=new PassThrough()
  const sleeping=Promise.withResolvers(), panel=Promise.withResolvers()
  let count=0
  const done=runDesktop(dir,{start,standbyLoop,standby:true,headless:true,trayInput:input,
    onSleep:sleeping.resolve,onPanel:app=>{count++;panel.resolve(app)}})
  try {
    await Promise.race([sleeping.promise,done])
    await runDesktop(dir,{start,standbyLoop,standby:true,headless:true})
    assert.equal(count,0)
    input.write('wake\r\n')
    const app=await Promise.race([panel.promise,done])
    assert.equal(count,1)
    await app.panel.locator('#standby').waitFor()
    input.write('exit\r\n')
    await done
    assert.ok(app.panel.isClosed())
    const server=await claimProfile(dir,()=>{})
    assert.ok(server)
    server.close()
  } finally {input.end();await done}
})
test('托盘意外退出时停止待机且不拉起面板', {timeout:5000},async t=>{
  const input=new PassThrough()
  const dir=fixture(t)
  await runDesktop(dir,{start:assert.fail,standbyLoop,standby:true,trayInput:input,
    onSleep:()=>input.end()})
})
test('管理页控制登录自启，刷新后回读，能修复旧路径且不改变计划', {timeout:30000}, async t=>{
  const dir=fixture(t,[{...job,enabled:false}])
  const before=storage(dir).load()
  let state='off'
  const actions=[]
  const startup=async action=>{
    if (state==='failure') throw Error('fixture')
    if (action!=='status') {
      actions.push(action)
      state=action==='enable'?'on':'off'
    }
    return state
  }
  const {context,panel:p}=await start(dir,{headless:true,schedule:false,allowStandby:true,startup})
  try {
    const toggle=p.getByRole('switch',{name:'开机自启动'})
    const expectSwitch=checked=>p.locator('#startup:enabled[aria-checked="'+checked+'"]').waitFor({timeout:3500})
    await expectSwitch(false)
    await toggle.click()
    await expectSwitch(true)
    await p.reload()
    await expectSwitch(true)
    await toggle.click()
    await expectSwitch(false)
    state='moved'
    await p.reload()
    await p.getByText('更新启动路径').click()
    await expectSwitch(true)
    assert.equal(state,'on')
    state='failure'
    await toggle.click()
    await p.locator('#startup-info.error').waitFor()
    assert.equal(await toggle.isDisabled(),true)
    state='conflict'
    await p.getByText('重新检查').click()
    await p.getByText(/同名启动项/).waitFor()
    assert.equal(await toggle.isDisabled(),true)
    const rejected=await p.evaluate(()=>window.shihuo('loginStartup',{enabled:true,path:'other'}))
    assert.ok(rejected.error)
    assert.deepEqual(actions,['enable','disable','enable'])
    assert.deepEqual(storage(dir).load(),before)
  } finally {await context.close()}
})
test('真实管理页待机、再次启动唤醒、关窗自动待机且显式退出才停止', {timeout:60000},async t=>{
  const dir=fixture(t,[{...job,enabled:false}])
  const first=Promise.withResolvers(), second=Promise.withResolvers(), sleeping=Promise.withResolvers()
  let count=0
  const input=new PassThrough(), asleepAgain=Promise.withResolvers()
  const done=runDesktop(dir,{headless:true,start,standbyLoop,trayInput:input,
    onPanel:app=>{(count++===0?first:second).resolve(app)},
    onSleep:()=>{(count===1?sleeping:asleepAgain).resolve()}})
  t.after(()=>input.end())
  const app=await Promise.race([first.promise,done])
  await app.panel.locator('#standby').click()
  await app.panel.locator('#no').click()
  assert.equal(app.panel.isClosed(),false)
  await app.panel.locator('#standby').click()
  await app.panel.locator('#yes').click()
  await sleeping.promise
  assert.equal(app.panel.isClosed(),true)
  await runDesktop(dir,{headless:true,start,standbyLoop})
  const resumed=await Promise.race([second.promise,done])
  try {
    await resumed.panel.locator('.job').waitFor()
    assert.equal(resumed.service.status().jobs[0].enabled,false)
    await resumed.panel.evaluate(()=>{
      const call=window.shihuo
      window.polls=0
      window.shihuo=(...args)=>{window.polls++;return call(...args)}
    })
    await delay(1800)
    assert.equal(await resumed.panel.evaluate(()=>window.polls),0)
  } finally { await resumed.panel.close() }
  await asleepAgain.promise
  assert.equal(await claimProfile(dir,assert.fail,false),null)
  input.write('exit\n')
  await done
})
