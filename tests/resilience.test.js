import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,readdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Scheduler,storage,LoginRequired,NetworkUnavailable,clock} from '../src/scheduler.js'
import {progress,reporter} from '../src/progress.js'
import {runDesktop} from '../src/desktop.js'
import {PassThrough} from 'node:stream'
import {setImmediate} from 'node:timers/promises'

const day='2000-04-01', start=Date.parse(day+'T11:30:00+08:00')
const job={id:'0:1:11:22',name:'示例',time:'10:00',start:day,enabled:true,checked:true,message:'示例问候',skip:false}
const second={...job,id:'0:1:11:99'}
const confirmed={day,confirmed:true}
function fixture(t,jobs=[job],days={}) {
  const dir=mkdtempSync(join(tmpdir(),'shihuo-recovery-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  const f={dir,time:start,chat:{process:assert.fail},alerts:[]}
  const now=()=>f.time
  storage(dir,now).write({jobs,days,logs:[]})
  f.boot=()=>new Scheduler(storage(dir,now),f.chat,now,()=>{},kind=>f.alerts.push(kind))
  f.app=f.boot()
  return f
}
function request(app) {
  const state=app.status()
  return {...confirmed,revision:state.revision,ids:state.jobs.filter(j=>j.missed).map(j=>j.id)}
}

test('断网按 1、2、5、10 分钟退避，联网提前恢复，跨日重置',async t=>{
  const f=fixture(t), app=f.app
  let attempts=0
  f.chat.process=async()=>{attempts++;throw new NetworkUnavailable()}
  for (const minutes of [1,2,5,10,10]) {
    assert.equal((await app.tick()).kind,'deferred')
    assert.equal(app.retryAfter-f.time,minutes*60000)
    f.time+=minutes*60000-1
    assert.equal(await app.tick(),undefined)
    f.time++
  }
  assert.equal(attempts,5)
  assert.deepEqual(f.alerts,['offline'])
  assert.equal(app.data.logs.length,1)
  assert.equal(app.data.days[job.id],undefined)
  f.time=Date.parse(day+'T23:55:00+08:00')
  await app.tick()
  assert.equal(clock(app.retryAfter).time,'23:59')
  f.time=app.retryAfter
  await app.tick()
  assert.equal(clock(app.retryAfter).time,'00:00')
  f.time=app.retryAfter
  assert.equal(await app.tick(),undefined)
  assert.equal(app.networkFailures,0)
  f.time+=10*3600000
  await app.tick()
  f.chat.process=async()=> 'skip'
  assert.equal(app.online(),true)
  assert.equal((await app.tick()).kind,'skip')
  assert.equal(app.online(),false)
  assert.equal(app.data.days[job.id],clock(f.time).day)
})
test('模拟连续断网一小时，9 次到期检查，重连只处理一次',async t=>{
  const f=fixture(t)
  let attempts=0
  f.chat.process=async()=>{attempts++;throw new NetworkUnavailable()}
  for(let i=0;i<60;i++) {await f.app.tick(); f.time+=60000}
  assert.equal(attempts,9)
  assert.equal(f.app.online(),true)
  f.chat.process=async(j,d,c,lock)=>{lock();return 'sent'}
  assert.equal((await f.app.tick()).kind,'sent')
  assert.equal(await f.boot().tick(),undefined)
})
test('登录失效冻结队列，重启仍保护，验证失败不恢复，复核后不启动手动暂停项',async t=>{
  const f=fixture(t,[job,second,{...job,id:'0:1:11:44',enabled:false}])
  let count=0
  f.chat.process=async()=>{count++;throw new LoginRequired()}
  await f.app.tick()
  assert.equal(await f.app.tick(),undefined)
  const app=f.boot()
  assert.equal(await app.tick(),undefined)
  assert.equal(count,1)
  assert.equal(app.status().loginHold,true)
  assert.equal(progress(app).when,'验证后')
  await assert.rejects(app.action('sendAllOnce',confirmed),/验证/)
  await app.action('toggle',{id:second.id,enabled:false})
  f.chat.verifyLogin=async()=>{throw new LoginRequired()}
  await assert.rejects(app.action('recoverLogin',confirmed),/登录/)
  assert.equal(app.data.loginHold,true)
  f.chat.verifyLogin=async ids=>assert.deepEqual(ids,[job.id])
  await assert.rejects(app.action('recoverLogin',{...confirmed,confirmed:false}),/确认/)
  await app.action('recoverLogin',confirmed)
  assert.deepEqual(app.data.jobs.map(j=>j.enabled),[true,false,false])
  f.chat.process=async j=>{assert.equal(j.skip,true);return 'skip'}
  assert.equal((await f.boot().tick()).kind,'skip')
  assert.equal(await f.boot().tick(),undefined)
})
test('登录错误立即停止批量，避免逐项失败，恢复前禁止发送',async t=>{
  const f=fixture(t,[job,second])
  f.chat.process=async()=>{throw new LoginRequired()}
  const batch=await f.app.action('sendAllOnce',confirmed)
  assert.ok(batch.stopped)
  assert.equal(batch.completed,1)
  assert.ok(f.app.data.jobs.every(j=>j.checked && j.enabled))
  await assert.rejects(f.app.action('once',{...job,...confirmed}),/登录/)
})
test('遗漏预览排除单独暂停、未到时间、明日计划、已聊、当日锁和待核对，发送前失败可补发',async t=>{
  const extra=[{enabled:false},{time:'12:00'},{start:'2000-04-02'},{seenSent:day,skip:true},
    {lastRun:{day,kind:'sent'}},{pendingDay:day},{checked:false,enabled:false,retryDay:day}]
    .map((v,i)=>({...job,id:'0:1:11:'+(i+30),...v}))
  const f=fixture(t,[job,second,...extra],{[extra[4].id]:day,[extra[5].id]:day})
  f.chat.process=async()=>{throw Error('preflight')}
  assert.equal((await f.app.tick()).kind,'error')
  const app=f.boot(), input=request(app)
  assert.deepEqual(input.ids,[job.id,second.id])
  for(const patch of [{confirmed:false},{day:'2000-03-31'},{revision:100},
    {ids:[job.id,job.id]},{ids:[extra[0].id]}, {ids:[]}]){
    await assert.rejects(app.action('sendMissed',{...input,...patch}),/预览/)
  }
  const calls=[]
  f.chat.process=async(j,d,c,lock)=>{
    calls.push(j.id)
    assert.ok(j.skip)
    if (j.id===second.id) return 'skip'
    lock()
    return 'sent'
  }
  const result=await app.action('sendMissed',input)
  assert.equal(result.sent,1)
  assert.equal(result.skip,1)
  assert.deepEqual(calls,input.ids)
  assert.deepEqual(request(f.boot()).ids,[])
  assert.equal(f.boot().data.jobs[0].enabled,false)
  assert.equal((await f.boot().tick()).kind,'skip')
  assert.deepEqual(calls,input.ids)
  assert.equal(await f.boot().tick(),undefined)
  await assert.rejects(app.action('sendMissed',input),/预览/)
})
test('固定发送保留原选择，遗漏补发始终排除今天已聊的会话',async t=>{
  const f=fixture(t,[{...job,seenSent:day}])
  assert.deepEqual(request(f.app).ids,[])
  f.chat.process=async(j,d,c,lock)=>{assert.equal(j.skip,false);lock();return 'sent'}
  assert.equal((await f.app.tick()).kind,'sent')
})
test('补发前暂停或停止不会进入发送阶段，也不能解开不确定记录',async t=>{
  for (const op of ['pauseAll','stopBatch']) {
    const f=fixture(t,[job,second])
    const gate=Promise.withResolvers()
    let calls=0, sent=0
    f.chat.process=async(j,d,c,lock)=>{calls++;await gate.promise;lock();sent++;return 'sent'}
    const batch=f.app.action('sendMissed',request(f.app))
    await f.app.action(op)
    gate.resolve()
    await batch
    assert.equal(sent,0)
    assert.equal(calls,1)
    assert.deepEqual(f.app.data.days,{})
  }
  const f=fixture(t)
  f.chat.process=async(j,d,c,lock)=>{lock();throw Error('receipt')}
  await f.app.action('sendMissed',request(f.app))
  assert.equal(progress(f.boot()).uncertain,1)
  assert.deepEqual(request(f.boot()).ids,[])
})
test('统一暂停只恢复本轮计划，单独保持暂停生效，过点后可手动补发',async t=>{
  const f=fixture(t,[job,second,{...job,id:'0:1:11:55',enabled:false}])
  assert.equal(await f.app.action('pauseAll'),2)
  await f.app.action('toggle',{id:job.id,enabled:false})
  const app=f.boot()
  assert.equal(await app.action('resumeTimed'),1)
  assert.equal(await app.action('resumeTimed'),0)
  assert.deepEqual(app.data.jobs.map(j=>j.enabled),[false,true,false])
  assert.equal(app.data.jobs[1].start,'2000-04-02')
  assert.deepEqual(request(app).ids,[second.id])
  assert.equal(await app.tick(),undefined)
  await app.action('pauseAll')
  assert.deepEqual(request(app).ids,[])
})
test('当日索引意外缺项也不能重发有待核对或发送回显的记录',async t=>{
  const f=fixture(t,[{...job,pendingDay:day},{...second,lastRun:{day,kind:'sent'}}])
  assert.equal(await f.app.tick(),undefined)
  assert.equal(progress(f.app).sent,1)
  assert.equal(progress(f.app).uncertain,1)
  assert.deepEqual(request(f.app).ids,[])
})
test('计划变更才轮换三份快照，损坏后退回上一份，恢复时不启用或重发',async t=>{
  const f=fixture(t), folder=join(f.dir,'backups')
  const files=()=>readdirSync(folder).map(name=>({name,
    ...JSON.parse(readFileSync(join(folder,name),'utf8'))})).sort((a,b)=>b.seq-a.seq)
  for (let i=1;i<=4;i++) await f.app.action('save',{...job,message:'示例'+i})
  f.chat.process=async()=> 'ready'
  await f.app.action('check',job)
  const slots=files()
  assert.deepEqual(slots.map(s=>s.seq),[5,4,3])
  assert.deepEqual(Object.keys(slots[0].jobs[0]).sort(),['id','message','name','skip','time'])
  assert.doesNotMatch(JSON.stringify(slots),/logs|lastCheck|lastRun|days|loginRequired/)
  writeFileSync(join(f.dir,'state.json'),'{')
  writeFileSync(join(folder,slots[0].name),'{}')
  const restored=f.boot()
  assert.equal(restored.data.jobs[0].message,'示例3')
  assert.ok(restored.status().restored)
  assert.ok(!restored.data.jobs[0].enabled && !restored.data.jobs[0].checked)
  assert.equal(progress(restored).uncertain,1)
  await assert.rejects(restored.action('once',{...job,...confirmed}),/已处理/)
  assert.equal((await restored.action('sendAllOnce',confirmed)).skip,1)
  assert.equal(await f.boot().tick(),undefined)
})
test('主配置丢失可恢复，所有快照损坏时停止，备份写入失败保留主配置锁',async t=>{
  const f=fixture(t)
  unlinkSync(join(f.dir,'state.json'))
  assert.ok(f.boot().status().restored)
  writeFileSync(join(f.dir,'state.json'),'{}')
  writeFileSync(join(f.dir,'backups','plans-1.json'),'bad')
  assert.throws(f.boot,/停止/)
  const other=fixture(t,[])
  writeFileSync(join(other.dir,'backups'),'file')
  other.app.binding=job
  await other.app.action('save',job)
  assert.equal(other.app.status().backupIssue,true)
  other.chat.process=async(j,d,c,lock)=>{lock();return 'sent'}
  await other.app.action('once',{...job,...confirmed})
  assert.equal(other.boot().data.days[job.id],day)
})
test('托盘私有输入流可在待机暂停与恢复，发送的控制摘要没有个人字段',async t=>{
  const f=fixture(t,[job,{...second,enabled:false}])
  const input=new PassThrough(),ready=Promise.withResolvers()
  const records=[]
  const done=runDesktop(f.dir,{trayInput:input,standby:true,start:assert.fail,
    standbyLoop:async(dir,signal,{attach})=>{
      attach(f.app)
      f.app.changed=reporter(f.app,line=>records.push(line),true)
      f.app.changed()
      ready.resolve()
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    }})
  try {
    await ready.promise
    input.write('pause\n')
    await setImmediate()
    assert.ok(f.app.data.jobs.every(j=>!j.enabled))
    input.write('resume\n')
    await setImmediate()
    assert.deepEqual(f.app.data.jobs.map(j=>j.enabled),[true,false])
    for (const line of records) assert.doesNotMatch(line,/示例|0:1:/)
    assert.ok(records.some(l=>l.startsWith('controls:01')))
  } finally {input.end();await done}
})
