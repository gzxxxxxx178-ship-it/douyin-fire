import test from 'node:test'
import assert from 'node:assert/strict'
import {Scheduler,LoginRequired,NetworkUnavailable} from '../src/scheduler.js'
import {formatProgress,progress,reporter,trayLine} from '../src/progress.js'
import {standbyLoop} from '../src/main.js'
import {storage} from '../src/scheduler.js'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const day='2000-05-03', now=Date.parse(day+'T12:00:00+08:00')
const job={id:'0:1:1:2',name:'模拟昵称',message:'模拟问候',skip:true,time:'10:00',
  start:day,checked:true,enabled:true}
function setup(jobs=[job],days={}) {
  let state={jobs,days,logs:[]}
  const store={load:()=>state,write:v=>{state=v}}
  return new Scheduler(store,{},()=>now)
}
test('托盘按会话统计，重复批量操作、试运行和日志截断不增加次数，重启与跨日正确',async()=>{
  const other={...job,id:'0:1:1:3',time:'11:00'}
  const app=setup([job,other])
  const lines=[]
  app.changed=reporter(app,line=>lines.push(line))
  app.changed()
  app.changed()
  assert.equal(lines.length,1)
  assert.equal(progress(app).color,'orange')
  app.chat.process=async (j,d,check,reserve)=>{
    if (j.id===other.id) return 'skip'
    reserve()
    assert.equal(progress(app).uncertain,0)
    return 'sent'
  }
  await app.action('check',{id:other.id})
  assert.equal(progress(app).skip,0)
  await app.tick()
  await app.tick()
  await app.action('sendAllOnce',{day,confirmed:true})
  app.persist(s=>{s.logs=[]})
  const reboot=new Scheduler(app.store,{},()=>now)
  assert.deepEqual(progress(reboot),{color:'green',state:'已完成',total:2,sent:1,skip:1,
    failed:0,uncertain:0,waiting:0,legacy:0,when:'明日10:00'})
  for(const line of lines) assert.doesNotMatch(line,/模拟|0:1:1:/)
  reboot.now=()=>now+12*3600000
  assert.equal(progress(reboot).waiting,2)
  assert.equal(progress(reboot).when,'10:00')
  await reboot.action('pauseAll')
  assert.equal(progress(reboot).color,'gray')
  await reboot.action('startAll')
  assert.equal(progress(reboot).color,'orange')
})
test('失败、登录过期、网络中断、结果待核对均不误报成功，补发恢复',async()=>{
  const app=setup()
  app.chat.process=async()=>{throw new NetworkUnavailable()}
  await app.tick()
  assert.equal(progress(app).state,'待联网')
  app.now=()=>now+60000
  app.chat.process=async()=>{throw new LoginRequired()}
  await app.tick()
  assert.equal(progress(app).color,'red')
  assert.equal(progress(app).state,'需登录')
  assert.equal(progress(app).failed,1)
  app.chat.process=async()=> 'ready'
  await app.action('check',job)
  assert.equal(progress(app).state,'需登录')
  app.chat.verifyLogin=async ids=>assert.deepEqual(ids,[job.id])
  await app.action('recoverLogin',{day,confirmed:true})
  assert.equal(progress(app).state,'待执行')
  app.chat.process=async (j,d,c,reserve)=>{reserve();return 'sent'}
  await app.action('once',{...job,confirmed:true,day})
  assert.equal(progress(app).sent,1)
  assert.equal(progress(app).failed,0)
  assert.equal(progress(app).color,'green')
  const unknown=setup()
  unknown.chat.process=async (j,d,c,reserve)=>{reserve(); throw Error()}
  await unknown.tick()
  assert.equal(progress(unknown).uncertain,1)
  assert.equal(progress(unknown).sent,0)
  assert.equal(progress(unknown).color,'red')
  assert.equal(progress(setup([job],{[job.id]:day})).legacy,1)
  assert.equal(progress(setup([])).color,'gray')
})
test('大列表提示不超出原生托盘限制，次日才启用不误计今日完成',()=>{
  const app=setup(Array.from({length:1200},(_,i)=>({...job,id:'0:1:1:'+i,time:'21:00'})))
  const summary=trayLine(app).split(':').slice(2).join(':')
  assert.ok(('拾火 · 管理页已打开\n'+summary).length<=63)
  assert.match(summary,/1200/)
  const tomorrow=progress(setup([{...job,start:'2000-05-04'}]))
  assert.equal(tomorrow.color,'orange')
  assert.equal(tomorrow.total,0)
  assert.equal(tomorrow.when,'明日10:00')
})
test('托盘长提示使用完整标签、两列和独立时间行，计数占满 60 字符也不截断',()=>{
  for (const n of [1,10,123,1000]) {
    const text=formatProgress({state:'待核对',total:6*n,sent:n,skip:n,waiting:n,
      failed:n,uncertain:n,legacy:n,when:'21:30'})
    const [title,...lines]=text.split('|')
    assert.ok(text.length<=60)
    if (n===1000) assert.equal(text.length,60)
    assert.ok(title.includes(String(6*n)))
    assert.deepEqual(lines.map(line=>line.replaceAll(' ','')),[
      '已发送'+n+'　跳过'+n,'待执行'+n+'　失败'+n,'待核对'+n+'　已处理'+n,'下次21:30'])
  }
})
test('数字位数不同时对齐右列，空间不足时优先保留异常、非零项和时间',()=>{
  const s={state:'待执行',total:1472,sent:121,skip:324,waiting:1024,
    failed:3,uncertain:0,legacy:0,when:'21:30'}
  assert.match(formatProgress(s),/121\u2007　跳过 324/)
  const full={...s,state:'需登录',total:6000,sent:1000,skip:1000,waiting:1000,
    failed:1000,uncertain:1000,legacy:1000}
  const text=formatProgress(full)
  assert.ok(text.length<=60)
  assert.match(text,/需登录….*已发送1000.*跳过1000.*待执行1000.*失败1000.*待核对1000\|下次21:30$/)
  const sparse=formatProgress({...full,total:5000,skip:0})
  assert.doesNotMatch(sparse,/…|跳过/)
  assert.match(sparse,/需登录.*待核对1000.*已处理1000\|下次21:30$/)
})
test('待机跨北京时间午夜只推送变化的统计，不唤起浏览器',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'shihuo-progress-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  storage(dir).write({jobs:[{...job,lastRun:{day,kind:'sent'}}],days:{[job.id]:day},logs:[]})
  let time=now+12*3600000-120000
  const lines=[], ctrl=new AbortController()
  await standbyLoop(dir,ctrl.signal,{now:()=>time,report:l=>lines.push(l),configure:assert.fail,
    wait:async ms=>{time+=ms;if(time>now+12*3600000) ctrl.abort()}})
  assert.equal(lines.length,2)
  assert.match(lines[0],/^stats:green:.*已发送 1/)
  assert.match(lines[1],/^stats:orange:.*待执行 1.*10:00/)
})
