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
  enabled:true,checked:true,start:'2025-01-01',skip:true}
function fixture(t,jobs=[]) {
  const dir=mkdtempSync(join(tmpdir(),'shihuo-standby-'))
  storage(dir).write({jobs,days:{},logs:[]})
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:200}))
  return dir
}
test('待机没有到期任务时不启动浏览器，按分钟唤醒',async t=>{
  const dir=fixture(t,[{...job,enabled:false}])
  const controller=new AbortController()
  let launched=0,delayMs
  await standbyLoop(dir,controller.signal,{
    now:()=>Date.parse('2026-12-20T01:01:19Z'),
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
test('真实管理页待机、再次启动唤醒、手动关闭退出，隐藏定时任务不触发', {timeout:40000},async t=>{
  const dir=fixture(t,[{...job,enabled:false}])
  const first=Promise.withResolvers(), second=Promise.withResolvers(), sleeping=Promise.withResolvers()
  let count=0
  const done=runDesktop(dir,{headless:true,start,standbyLoop,
    onPanel:app=>{(count++===0?first:second).resolve(app)},onSleep:sleeping.resolve})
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
  await done
})
