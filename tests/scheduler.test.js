import test from 'node:test'
import assert from 'node:assert/strict'
import { Scheduler, NetworkUnavailable, clock, validate, storage } from '../src/scheduler.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const job = {id:'0:1:12:34', name:'小雨', time:'21:00', message:'晚安', skip:true}
const t0 = Date.parse('2026-12-11T12:00:00Z')
const hour = 3600000

async function fixture(t, send = reserve => { reserve(); return 'sent' }) {
  const dir = mkdtempSync(join(tmpdir(),'shihuo-test-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const state = { time:t0, count:0 }
  const chat = {current: async () => job, process:async (j,day,check,reserve) => {
    if (check) return 'ready'
    state.count++
    return send(reserve)
  }}
  state.boot = () => new Scheduler(storage(dir), chat, () => state.time)
  state.app = state.boot()
  await state.app.action('bind')
  await state.app.action('save',job)
  state.enable = async () => {
    await state.app.action('check',job)
    await state.app.action('toggle',{id:job.id,enabled:true})
  }
  return state
}
test('北京时间跨月', () => {
  assert.deepEqual(clock(Date.parse('2026-11-30T15:59:59Z')), {day:'2026-11-30', time:'23:59', tomorrow:'2026-12-01'})
  assert.equal(clock(Date.parse('2026-11-30T16:00:00Z')).day,'2026-12-01')
})
test('拒绝群聊、空白、多行、无效时间', () => {
  for (const patch of [{id:'0:2:12:34'}, {message:' '}, {message:'1\n2'}, {time:'24:30'}]) {
    assert.throws(() => validate({...job, ...patch}))
  }
})
test('暂停为默认值，必须试运行，编辑后重置', async t => {
  const f = await fixture(t)
  assert.equal(f.app.status().jobs[0].enabled, false)
  await assert.rejects(f.app.action('toggle',{id:job.id,enabled:true}),/试运行/)
  await f.enable()
  await f.app.action('save',{...job, name:'冒名', message:'明天见'})
  const current = f.app.status().jobs[0]
  assert.equal(current.name,job.name)
  assert.equal(current.enabled || current.checked,false)
  assert.equal(f.count,0)
})
test('时间已过则明天开始，错过后当日恢复运行，重启和并发不重复',async t => {
  const f = await fixture(t)
  f.time += hour
  await f.enable()
  await f.app.tick()
  assert.equal(f.count,0)
  f.time += 25*hour
  await Promise.all([f.app.tick(),f.app.tick()])
  await f.boot().tick()
  assert.equal(f.count,1)
  f.time += 24*hour
  await f.boot().tick()
  assert.equal(f.count,2)
})
test('删除重建仍保留今日记录',async t => {
  const f = await fixture(t)
  await f.enable()
  f.time += hour
  await f.app.tick()
  await f.app.action('remove',job)
  await f.app.action('bind')
  await f.app.action('save',{...job,time:'22:00'})
  await f.enable()
  f.time += hour
  await f.app.tick()
  assert.equal(f.count,1)
})
test('22:00 的计划在 23:30 可补发，断网跨天不补昨天的任务',async t=>{
  let offline=true
  const f=await fixture(t,reserve=>{
    if (offline) throw new NetworkUnavailable()
    reserve()
    return 'sent'
  })
  await f.app.action('save',{...job,time:'22:00'})
  await f.enable()
  f.time+=3.5*hour
  assert.equal((await f.app.tick()).kind,'deferred')
  await f.app.tick()
  assert.equal(f.count,1)
  f.time+=hour
  offline=false
  assert.equal(await f.app.tick(),undefined)
  assert.equal(f.count,1)
  f.time+=23*hour
  assert.equal(clock(f.time).time,'23:30')
  assert.equal((await f.boot().tick()).kind,'sent')
  assert.equal(await f.boot().tick(),undefined)
})
test('进入发送阶段后断网也不自动重试',async t=>{
  const f=await fixture(t,reserve=>{reserve();throw new NetworkUnavailable()})
  await f.enable()
  f.time+=hour
  assert.equal((await f.app.tick()).kind,'error')
  f.time+=hour
  await f.boot().tick()
  assert.equal(f.count,1)
  assert.equal(f.app.status().jobs[0].today,true)
})
test('点击前持久化，未知结果暂停且不回显异常细节', async t => {
  let recorded
  const f = await fixture(t, reserve => {
    reserve()
    recorded = f.boot().status().jobs[0].today
    throw Error('网页敏感内容')
  })
  await f.enable()
  f.time += hour
  const result = await f.app.tick()
  assert.equal(recorded,true)
  assert.equal(result.kind,'error')
  assert.doesNotMatch(result.detail,/敏感/)
  assert.equal(f.boot().status().jobs[0].enabled,false)
  await f.boot().tick()
  assert.equal(f.count,1)
})
test('磁盘写入失败时停止调度', async t => {
  let clicked = false
  const f = await fixture(t, reserve => { reserve(); clicked = true })
  await f.enable()
  f.time += hour
  f.app.store.write = () => {throw Error('IO')}
  await assert.rejects(f.app.tick(), /写入失败/)
  assert.equal(f.app.status().fault,true)
  assert.equal(clicked,false)
})

const once = {id:job.id, day:clock(t0).day, confirmed:true, message:'本次问候', skip:false}
test('发送前故障不占当日次数，重启后手动补发必须复查网页，未知结果不解锁',async t=>{
  const f=await fixture(t,()=>{throw Error('mock')})
  await f.enable()
  f.time+=hour
  const events=[]
  f.app.alert=code=>events.push(code)
  assert.equal((await f.app.tick()).kind,'error')
  const app=f.boot()
  app.alert=code=>events.push(code)
  const before=app.status().jobs[0]
  assert.ok(before.retry && !before.enabled && !before.today)
  assert.equal(await app.tick(),undefined)
  let checked
  app.chat.process=async (j,d,c,reserve)=>{checked=j.skip;reserve();throw Error('no receipt')}
  assert.equal((await app.action('once',once)).kind,'error')
  assert.equal(checked,true)
  assert.deepEqual(events,['failed','uncertain'])
  const after=f.boot().status().jobs[0]
  assert.ok(after.uncertain && after.today && !after.retry)
  await assert.rejects(f.boot().action('once',once),/已处理/)
})
test('已聊后的批量预览和执行都跳过，旧版当日锁继续生效',async t=>{
  const f=await fixture(t)
  f.app.chat.process=async()=>'skip'
  await f.app.action('check',job)
  const status=f.boot().status().jobs[0]
  assert.ok(status.skipBatch && !status.today)
  f.app.chat.process=assert.fail
  assert.equal((await f.app.action('sendAllOnce',{day:once.day,confirmed:true})).skip,1)
  f.app.persist(s=>{s.days[job.id]=once.day})
  await assert.rejects(f.boot().action('once',once),/已处理/)
})
test('单次发送校验明确确认、日期、收件人与文案',async t => {
  const f = await fixture(t)
  for (const patch of [{confirmed:false},{day:'2000-01-01'},{id:'0:1:1:2'},{message:'  '},{skip:null}]) {
    await assert.rejects(f.app.action('once',{...once,...patch}))
  }
  assert.equal(f.count,0)
})
test('手动与定时共享今日锁，重启和重复点击不重发，明天正常运行',async t => {
  const f = await fixture(t)
  await f.enable()
  f.time += hour
  const sending = f.app.action('once',once)
  await Promise.all([f.app.tick(),assert.rejects(f.app.action('once',once),/正在处理/)])
  assert.equal((await sending).kind,'sent')
  const app = f.boot()
  await assert.rejects(app.action('once',once),/今天已处理/)
  await app.tick()
  assert.equal(f.count,1)
  assert.equal(app.status().jobs[0].enabled,true)
  f.time += 24*hour
  await app.tick()
  assert.equal(f.count,2)
})
test('单次发送检查失败不改计划，进入发送阶段后未知结果禁止再发',async t => {
  let atSend = false
  const f = await fixture(t,reserve => {
    if (atSend) reserve()
    throw new Error('错误细节')
  })
  await f.enable()
  assert.equal((await f.app.action('once',once)).kind,'error')
  assert.equal(f.app.status().jobs[0].today,false)
  atSend = true
  assert.equal((await f.app.action('once',once)).kind,'error')
  const app = f.boot()
  assert.equal(app.status().jobs[0].today,true)
  assert.equal(app.status().jobs[0].enabled,true)
  await assert.rejects(app.action('once',once),/今天已处理/)
})

test('五项试运行一次，混合结果不阻塞，批量启动不改原起始日，暂停持久化',async t => {
  const {app,boot} = await fixture(t)
  for (let i=1; i<=4; i++) {
    const item = {...job, id:'0:1:12:'+(34+i), name:'样本'+i}
    app.chat.current = async () => item
    await app.action('bind')
    await app.action('save',item)
  }
  const calls = []
  app.chat.process = async (item,day,check) => {
    calls.push({id:item.id,check})
    if (calls.length===2) throw Error('bad')
    return calls.length===3 ? 'skip' : 'ready'
  }
  assert.equal(await app.action('startAll'),0)
  const checking = app.action('checkAll')
  assert.equal(app.status().batch.running,true)
  await assert.rejects(app.action('checkAll'),/正在处理/)
  assert.deepEqual(await checking,{total:5,completed:5,ready:3,failed:1,skip:1,running:false})
  assert.equal(calls.length,5)
  assert.equal(new Set(calls.map(x=>x.id)).size,5)
  assert.ok(calls.every(x=>x.check))
  assert.equal(app.status().jobs.some(j=>j.enabled || j.today),false)
  await app.action('toggle',{id:job.id,enabled:true})
  app.now = () => t0+2*hour
  assert.equal(await app.action('startAll'),3)
  assert.equal(app.status().jobs[0].start,clock(t0).day)
  assert.equal(app.status().jobs[2].start,clock(t0).tomorrow)
  assert.equal(app.status().jobs[1].enabled,false)
  assert.equal(await app.action('startAll'),0)
  assert.equal(await app.action('pauseAll'),4)
  assert.equal(boot().status().jobs.some(j=>j.enabled),false)
})
test('定时检查中可一键暂停且不进入发送阶段',async t => {
  const f=await fixture(t)
  await f.enable()
  f.time+=hour
  let release, clicked = false
  f.app.chat.process=async (j,day,check,reserve)=>{
    await new Promise(resolve=>{release=resolve})
    reserve()
    clicked=true
  }
  const running=f.app.tick()
  assert.equal(await f.app.action('pauseAll'),1)
  release()
  assert.equal((await running).kind,'paused')
  assert.equal(clicked,false)
  const after=f.boot().status().jobs[0]
  assert.ok(after.checked && !after.enabled && !after.today)
})
test('空列表没有可启动项，拒绝空列表试运行及纯零宽文案',async t=>{
  const {app}=await fixture(t)
  await app.action('remove',job)
  await assert.rejects(app.action('checkAll'),/先添加/)
  assert.equal(await app.action('startAll'),0)
  assert.equal(await app.action('pauseAll'),0)
  assert.throws(()=>validate({...job,message:'\u200b'}))
})

const sendAll = {day:clock(t0).day,confirmed:true}
async function addFriends(f,n) {
  for (let i=1; i<n; i++) {
    const item={...job,id:'0:1:12:'+(34+i),name:'样本'+i,skip:false,message:'问候'+i}
    f.app.chat.current=async()=>item
    await f.app.action('bind')
    await f.app.action('save',item)
  }
}
test('全部发送一次逐项强制去重，保留文案和定时，跳过本机记录、试运行已发和网页新消息',async t=>{
  const f=await fixture(t)
  await addFriends(f,5)
  await f.enable()
  await f.app.action('once',once)
  const initial = f.app.status().jobs
  const calls=[]
  f.app.chat.process=async (row,day,check,reserve)=>{
    if(check) return 'skip'
    calls.push({id:row.id,message:row.message,skip:row.skip})
    if(row.id===initial[2].id) return 'skip'
    if(row.id===initial[3].id) throw Error('no history')
    reserve()
    return 'sent'
  }
  await f.app.action('check',initial[1])
  const batch=await f.app.action('sendAllOnce',sendAll)
  assert.equal(batch.completed,5)
  assert.equal(batch.sent,1)
  assert.equal(batch.skip,3)
  assert.equal(batch.failed,1)
  assert.deepEqual(calls,initial.slice(2).map(j=>({id:j.id,message:j.message,skip:true})))
  assert.deepEqual(f.app.status().jobs.map(j=>[j.skip,j.enabled]), initial.map(j=>[j.skip,j.enabled]))
  const reboot=f.boot()
  const second=await reboot.action('sendAllOnce',sendAll)
  assert.equal(second.skip,4)
  assert.equal(second.failed,1)
  assert.equal(calls.length,4)
  assert.equal(calls.at(-1).id,initial[3].id)
})
test('全部发送一次拒绝并发、过期和未确认请求，停止后不再发出',async t=>{
  const f=await fixture(t)
  await addFriends(f,2)
  await assert.rejects(f.app.action('sendAllOnce',{...sendAll,confirmed:false}),/未确认/)
  await assert.rejects(f.app.action('sendAllOnce',{...sendAll,day:'2001-01-01'}),/日期/)
  let release,actions=0
  f.app.chat.process=async (j,day,check,reserve)=>{
    await new Promise(resolve=>{release=resolve})
    reserve()
    actions++
    return 'sent'
  }
  const pending=f.app.action('sendAllOnce',sendAll)
  await assert.rejects(f.app.action('sendAllOnce',sendAll),/正在处理/)
  await f.app.action('stopBatch')
  release()
  const batch=await pending
  assert.equal(batch.stopped,true)
  assert.equal(batch.completed,0)
  assert.equal(actions,0)
  assert.equal(f.app.status().jobs.some(j=>j.today),false)
})
test('批量发送跨日停止，未确认回显不重发',async t=>{
  const f=await fixture(t)
  await addFriends(f,2)
  let attempts=0
  f.app.chat.process=async (j,day,check,reserve)=>{
    reserve()
    attempts++
    throw Error('no receipt')
  }
  const batch=await f.app.action('sendAllOnce',sendAll)
  assert.equal(batch.failed,2)
  assert.equal((await f.boot().action('sendAllOnce',sendAll)).skip,2)
  assert.equal(attempts,2)
  f.time+=24*hour
  f.app.chat.process=async (j,day,check,reserve)=>{
    reserve()
    f.time+=24*hour
    return 'sent'
  }
  const crossed=await f.app.action('sendAllOnce',{...sendAll,day:clock(f.time).day})
  assert.ok(crossed.stopped)
  assert.equal(crossed.completed,1)
})
