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

test('启用后只改时间，已过和刚到的计划都能当日补发，重启仍查重且只执行一次',async t=>{
  const lastCheck={day,time:'08:15',result:'ready'}
  const f=fixture(t,[{...job,time:'14:00',lastCheck},{...second,start:'2000-04-02'}])
  const calls=[]
  f.chat.process=async (j,date,check,reserve)=>{
    calls.push([j.id,date,j.skip,check])
    if(j.id===second.id && j.skip) return 'skip'
    reserve()
    return 'sent'
  }
  await f.app.action('save',{...job,name:'其他名字'})
  await f.app.action('save',{...second,time:'11:30'})
  const app=f.boot()
  const state=app.status()
  assert.deepEqual(state.jobs.map(j=>j.id),[job.id,second.id])
  assert.ok(state.jobs.every(j=>j.enabled && j.checked && j.missed && j.next==='今天' && !j.skip))
  assert.equal(state.jobs[0].name,job.name)
  assert.deepEqual(state.jobs[0].lastCheck,lastCheck)
  assert.equal(progress(app).waiting,2)
  assert.equal(calls.length,0)
  assert.equal((await app.tick()).kind,'sent')
  assert.equal((await app.tick()).kind,'skip')
  assert.ok(app.status().jobs.every(j=>j.today && !j.missed))
  await app.action('save',{...job,time:'09:12'})
  await app.action('save',{...second,time:'09:12'})
  assert.equal(await f.boot().tick(),undefined)
  assert.deepEqual(calls,[[job.id,day,true,false],[second.id,day,true,false]])
  f.time+=86400000
  const tomorrow=f.boot()
  await tomorrow.tick()
  await tomorrow.tick()
  assert.deepEqual(calls.slice(2),[[job.id,'2000-04-02',false,false],[second.id,'2000-04-02',false,false]])
})

test('时间改到今天稍后会等待新时间，原先明天开始的计划也可改到今天，原样保存不重排',async t=>{
  const f=fixture(t,[{...job,start:'2000-04-02'},second])
  const {app}=f
  await app.action('save',job)
  assert.deepEqual(app.data.jobs,[{...job,start:'2000-04-02'},second])
  await app.action('save',{...second,time:'16:05'})
  await app.action('save',{...job,time:'16:05'})
  assert.deepEqual(app.data.jobs.map(j=>j.id),[job.id,second.id])
  assert.equal(progress(app).when,'16:05')
  assert.equal(await app.tick(),undefined)
  f.time=Date.parse(day+'T16:05:00+08:00')
  f.chat.process=async (j,date,check,reserve)=>{reserve();return 'sent'}
  assert.equal((await f.boot().tick()).kind,'sent')
  assert.equal((await f.boot().tick()).kind,'sent')
  assert.equal(await f.boot().tick(),undefined)
})

test('改时保留暂停、已聊和待核对，不能靠改时跳过试运行或恢复暂停',async t=>{
  const paused={...job,id:'0:1:11:33',enabled:false,suspended:true}
  const unchecked={...job,id:'0:1:11:44',enabled:false,checked:false,start:''}
  const f=fixture(t,[{...job,pendingDay:day},{...second,seenSent:day},paused,unchecked],{[job.id]:day})
  for(const j of f.app.data.jobs) await f.app.action('save',{...j,time:'09:25',enabled:true,checked:true,start:day})
  const app=f.boot()
  assert.equal((await app.tick()).kind,'skip')
  assert.equal(await app.tick(),undefined)
  const [pending,seen,off,newPlan]=app.status().jobs
  assert.ok(pending.uncertain && !pending.missed)
  assert.ok(seen.today && seen.lastRun.kind==='skip')
  assert.ok(off.suspended && off.checked && !off.enabled && !off.missed)
  assert.ok(!newPlan.checked && !newPlan.enabled)
  assert.equal(progress(app).uncertain,1)
  assert.equal(progress(app).skip,1)
})

test('改文案或跳过规则仍需重新试运行，过期的编辑不能意外启用当天补发',async t=>{
  const {app}=fixture(t,[job,second])
  const preview={day,revision:app.revision}
  await assert.rejects(app.action('save',{...job,time:'11:30',preview:{...preview,due:false}}),/已到/)
  await app.action('save',{...job,time:'09:00',skip:true})
  await assert.rejects(app.action('save',{...second,time:'09:00',preview}),/重新/)
  await assert.rejects(app.action('save',{...second,time:'09:00',preview:{day:'2000-03-31',revision:app.revision}}),/重新/)
  await app.action('save',{...second,time:'09:00',message:'新文案'})
  assert.ok(app.data.jobs.every(j=>!j.enabled && !j.checked))
  assert.equal(await app.tick(),undefined)
})

test('改时补发进入发送阶段后结果不明，改到更早或重启都保留当日锁',async t=>{
  const f=fixture(t,[{...job,time:'15:00'}])
  let attempts=0
  f.chat.process=async (j,date,check,reserve)=>{
    attempts++
    reserve()
    throw new Error('模拟回显超时')
  }
  const {app}=f
  await app.action('save',job)
  assert.ok((await app.tick()).uncertain)
  await app.action('save',{...job,time:'08:45'})
  const restored=f.boot()
  assert.equal(await restored.tick(),undefined)
  const plan=restored.status().jobs[0]
  assert.ok(plan.uncertain && plan.today && !plan.missed && plan.skipBatch && !plan.enabled)
  assert.equal(attempts,1)
})

test('改时后的补发遵守登录冻结、断网退避和跨日规则',async t=>{
  const f=fixture(t,[{...job,time:'15:00'}])
  const {app}=f
  app.persist(s=>{s.loginHold=true})
  await app.action('save',job)
  assert.equal(await app.tick(),undefined)
  f.chat.verifyLogin=async()=>{}
  await app.action('recoverLogin',confirmed)
  let calls=0
  f.chat.process=async j=>{calls++;assert.equal(j.skip,true);throw new NetworkUnavailable()}
  assert.equal((await app.tick()).kind,'deferred')
  assert.equal(await app.tick(),undefined)
  f.time=Date.parse('2000-04-02T00:01:00+08:00')
  assert.equal(await app.tick(),undefined)
  assert.equal(calls,1)
  assert.equal(progress(app).when,job.time)
})

test('从统一暂停恢复后改时间，已聊记录只跳过当天，不再误报手动遗漏',async t=>{
  const f=fixture(t,[{...job,skip:true,lastCheck:{day,result:'skip'}}])
  const {app}=f
  await app.action('pauseAll')
  await app.action('resumeTimed')
  assert.equal(app.status().jobs[0].resumedDay,day)
  await app.action('save',{...job,skip:true,time:'09:20'})
  const current=app.status().jobs[0]
  assert.equal(current.resumedDay,undefined)
  assert.ok(current.enabled && !current.missed && current.skipBatch)
  assert.equal((await app.tick()).kind,'skip')
  assert.equal(await f.boot().tick(),undefined)
  f.time+=86400000
  const next=f.boot().status().jobs[0]
  assert.ok(next.missed && !next.skipBatch)
})

test('断网按 1、2、5、10 分钟退避，联网提前恢复，跨日重置',async t=>{
  const f=fixture(t), app=f.app
  f.time+=59990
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
  f.time+=59990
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
  unlinkSync(join(other.dir,'backups'))
  other.chat.process=async()=> 'ready'
  await other.app.action('check',job)
  assert.equal(other.app.status().backupIssue,false)
  assert.equal(readdirSync(join(other.dir,'backups')).length,1)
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

test('连续处理 200 项同时间计划，串行落锁，执行状态不触发快照，重启无重复',async t=>{
  const jobs=Array.from({length:200},(_,i)=>({...job,id:'0:1:11:'+(1000+i)}))
  const {app,chat,dir,boot}=fixture(t,jobs)
  const calls=[], writes=[]
  const write=app.store.write
  app.store.write=(data,changed)=>{writes.push(changed);write(data,changed)}
  let running=false
  chat.process=async (j,date,check,reserve)=>{
    assert.equal(running,false)
    running=true
    calls.push(j.id)
    reserve()
    await setImmediate()
    running=false
    return 'sent'
  }
  await Promise.all([app.drain(),app.drain()])
  assert.deepEqual(calls,jobs.map(j=>j.id))
  assert.deepEqual(writes,Array(400).fill(false))
  assert.equal(app.data.logs.length,50)
  assert.equal(readdirSync(join(dir,'backups')).length,1)
  const restarted=boot()
  assert.equal(progress(restarted).sent,200)
  await restarted.drain()
  assert.equal(calls.length,200)
  await app.action('remove',jobs[0])
  assert.equal(writes.at(-1),true)
  assert.equal(readdirSync(join(dir,'backups')).length,2)
})

test('连续调度在两项之间响应暂停、退出和跨日',async t=>{
  for (const reason of ['pause','exit','midnight']) {
    const f=fixture(t,[job,second]), ctrl=new AbortController()
    let calls=0
    f.chat.process=async()=>{
      calls++
      if(reason==='pause') setImmediate().then(()=>f.app.action('pauseAll'))
      if(reason==='exit') ctrl.abort()
      if(reason==='midnight') f.time=Date.parse('2000-04-02T00:00:00+08:00')
      return 'skip'
    }
    await f.app.drain(ctrl.signal)
    assert.equal(calls,1,reason)
  }
})

test('批量改时只写一次，拒绝过期、重复和未知编号，保护暂停、当日锁与未选项',async t=>{
  const third={...job,id:'0:1:11:33',pendingDay:day}
  const fourth={...job,id:'0:1:11:44',time:'21:00'}
  const f=fixture(t,[job,{...second,enabled:false,suspended:true},third,fourth],{[third.id]:day})
  const {app}=f
  const input={...confirmed,revision:0,ids:[job.id,second.id,third.id],time:'09:15',due:true}
  for(const patch of [{confirmed:false},{revision:1},{day:'2000-03-31'},{time:'25:00'},{due:false},
    {ids:[]},{ids:[job.id,job.id]},{ids:[job.id,'missing']}]) {
    await assert.rejects(app.action('retimeMany',{...input,...patch}))
  }
  f.time+=3600000
  await assert.rejects(app.action('retimeMany',{...input,time:'12:00',due:false}))
  assert.equal(app.revision,0)
  assert.equal(await app.action('retimeMany',input),3)
  assert.equal(app.revision,1)
  await assert.rejects(app.action('retimeMany',input))
  const state=f.boot().status()
  assert.deepEqual(state.jobs.map(j=>j.time),['09:15','09:15','09:15','21:00'])
  assert.ok(state.jobs[1].suspended && !state.jobs[1].enabled && state.jobs[2].uncertain)
  const calls=[]
  f.chat.process=async j=>{calls.push([j.id,j.skip]);return 'skip'}
  await app.drain()
  assert.deepEqual(calls,[[job.id,true]])
})

test('顺序轮换与预览一致，试运行、跳过、单发、结果未知不推进，改时与重启保留',async t=>{
  const plan={...job,alternatives:['第二条','第三条'],rotation:'sequence'}
  const f=fixture(t,[plan])
  const next=()=>f.boot().status().jobs[0].nextMessage
  const sent=[]
  f.chat.process=async(j,d,check,reserve)=>{
    if(check) return 'ready'
    reserve()
    sent.push(j.message)
    return 'sent'
  }
  await f.app.action('check',job)
  assert.equal(next(),job.message)
  await f.app.tick()
  assert.equal(next(),'第二条')
  assert.equal(f.app.data.jobs[0].lastRun.time,'11:30')
  await f.app.action('save',{...plan,time:'10:30'})
  assert.equal(next(),'第二条')
  const tomorrow=()=>{f.time+=86400000;return {...confirmed,day:clock(f.time).day}}
  await f.boot().action('once',{...tomorrow(),...job,message:'临时'})
  assert.equal(next(),'第二条')
  const batch=tomorrow()
  await f.boot().action('sendAllOnce',batch)
  assert.equal(next(),'第三条')
  assert.deepEqual(sent,[job.message,'临时','第二条'])
  tomorrow()
  f.chat.process=async()=> 'skip'
  await f.boot().tick()
  assert.equal(next(),'第三条')
  tomorrow()
  f.chat.process=async(j,d,c,reserve)=>{reserve();return 'sent'}
  await f.boot().tick()
  assert.equal(next(),job.message)
  tomorrow()
  f.chat.process=async(j,d,c,reserve)=>{reserve();throw Error('mock')}
  await f.boot().tick()
  assert.ok(f.boot().status().jobs[0].uncertain)
  assert.equal(next(),job.message)
})

test('随机轮换不连续重复，保存校验重复和长度，备份只恢复文案和模式',async t=>{
  const f=fixture(t)
  const plan={...job,alternatives:['乙','丙'],rotation:'random'}
  for(const patch of [{rotation:'bad'},{alternatives:[job.message]},{alternatives:[' ']},
    {alternatives:['a'.repeat(101)]},{alternatives:Array(20).fill('x')}]) {
    await assert.rejects(f.app.action('save',{...plan,...patch}))
  }
  assert.equal(await f.app.action('save',plan),'check')
  assert.ok(!f.app.data.jobs[0].checked && !f.app.data.jobs[0].enabled)
  f.chat.process=async(j,d,c,reserve)=>{reserve();return 'sent'}
  for(let i=0;i<8;i++) {
    const app=f.boot(), before=app.status().jobs[0].nextMessage
    await app.action('sendAllOnce',{...confirmed,day:clock(f.time).day})
    assert.notEqual(f.boot().status().jobs[0].nextMessage,before)
    f.time+=86400000
  }
  unlinkSync(join(f.dir,'state.json'))
  const restored=f.boot().status().jobs[0]
  assert.deepEqual(restored.alternatives,plan.alternatives)
  assert.equal(restored.rotation,'random')
  assert.ok(restored.uncertain && !restored.enabled && !restored.checked)
})
