import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,existsSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Accounts} from '../src/accounts.js'
import {Fleet} from '../src/fleet.js'
import {start,standbyLoop} from '../src/main.js'
import {CHAT} from '../src/chat.js'
import {storage,clock,LoginRequired} from '../src/scheduler.js'

const html=readFileSync(new URL('./chat.html',import.meta.url),'utf8')
const now=()=>Date.parse('2000-03-15T04:00:00Z')
const job=(owner,peer=22)=>({name:'模拟好友',id:'0:1:'+owner+':'+peer,message:'示例',time:'00:00',
  enabled:true,checked:true,start:'2000-01-01',skip:false})
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'shihuo-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:200}))
  return new Accounts(root,now)
}
function seed(a,id,jobs) {
  const path=a.dir(id)
  mkdirSync(path,{recursive:true})
  storage(path,now).write({jobs,days:{},logs:[]})
}
function add(a,i=44) {
  const id=a.add('模拟'+i,'blue')
  a.bind(id,String(i))
  a.pause(id,false)
  return id
}
test('原账号原位保留，重复身份、路径越界、清除与恢复保护',t=>{
  const a=fixture(t)
  assert.equal(a.dir('main'),a.root)
  assert.equal(existsSync(a.file),false)
  assert.throws(()=>a.add('模拟','rose'),/验证/)
  a.bind('main','11')
  const id=add(a)
  seed(a,id,[job(44)])
  const b=a.add('模拟','rose')
  assert.throws(()=>a.bind(b,'44'),/已绑定/)
  assert.throws(()=>a.pause(b,false),/验证/)
  assert.throws(()=>a.dir('../'),/找不到/)
  a.rename(id,'示例','green')
  a.select(id)
  assert.throws(()=>a.archive(id,true))
  a.select('main')
  a.archive(id,true)
  assert.throws(()=>a.select(id))
  assert.throws(()=>a.bind(b,'44'))
  assert.throws(()=>a.purge(id,'模拟'))
  a.archive(id,false)
  assert.equal(storage(a.dir(id)).load().jobs.length,1)
  assert.ok(a.get(id).paused)
  a.archive(id,true)
  const dir=a.dir(id)
  a.purge(id,'示例')
  assert.ok(!existsSync(dir))
  assert.throws(()=>new Accounts(a.root,now).bind(b,'44'),/明天/)
  writeFileSync(a.file,'{')
  assert.throws(()=>new Accounts(a.root),/停止/)
})
test('仅当前账号、暂停、后台串行、故障隔离和重启防重复',async t=>{
  const a=fixture(t)
  a.bind('main','11')
  const id=add(a), other=add(a,55)
  seed(a,'main',[job(11)])
  seed(a,id,[job(44)])
  seed(a,other,[job(55)])
  const reports=[]
  const f=new Fleet(a,{now,report:line=>reports.push(line),controls:true})
  const calls=[]
  for(const [key,s] of f.services) s.chat.process=async(j,d,c,reserve)=>{
    assert.equal(j.skip,key!=='main')
    calls.push(key)
    if(key===id)throw new LoginRequired()
    reserve()
    return 'sent'
  }
  await f.drain()
  assert.deepEqual(calls,['main'])
  await f.manage({op:'mode',confirmed:true,value:true})
  await f.manage({op:'pause',id:other,value:true})
  await f.drain()
  assert.deepEqual(calls,['main',id])
  assert.ok(f.services.get(id).data.loginHold)
  a.pause(other,false)
  await f.drain()
  assert.deepEqual(calls,['main',id,other])
  assert.equal(f.summary().total.sent,2)
  assert.ok(reports.some(l=>l.startsWith('stats:red:')))
  assert.ok(!reports.join('').includes('模拟'))
  const again=new Fleet(new Accounts(a.root,now),{now,launch:()=>calls.push('重复')})
  await again.drain()
  assert.equal(calls.length,3)
  await again.action('pauseAll')
  assert.ok(again.list.every(s=>!s.data.jobs[0].enabled))
  await again.action('resumeTimed')
  assert.ok(again.current.data.jobs[0].enabled)
  assert.ok(again.services.get(other).data.jobs[0].enabled)
  assert.equal(again.services.get(id).data.jobs[0].enabled,false)
  assert.ok(again.services.get(id).data.jobs[0].suspended)
  const s=again.services.get(id)
  await assert.rejects(s.action('previewImport',{text:JSON.stringify({format:'shihuo-plans',version:1,jobs:[job(55)]})}),/其他账号/)
  writeFileSync(join(a.dir(id),'state.json'),'{')
  const restored=new Fleet(a,{now})
  assert.ok(restored.services.get(id).status().restored)
  assert.equal(restored.current.data.days[job(11).id],clock(now()).day)
})
test('多账号模拟压力，串行执行，禁止运行中切换，重启无重复',async t=>{
  const a=fixture(t)
  a.bind('main','11')
  for(let i=100;i<112;i++)seed(a,add(a,i),Array.from({length:8},(_,k)=>job(i,k+200)))
  a.mode(true)
  const before=process.memoryUsage().heapUsed
  const f=new Fleet(a,{now})
  let calls=0,inFlight=0,peak=0
  for(const s of f.list)s.chat.process=async(j,d,c,reserve)=>{
    peak=Math.max(peak,++inFlight)
    if(!calls++)await assert.rejects(f.manage({op:'switch',id:a.data.items[1].id,confirmed:true}),/正在处理/)
    reserve()
    inFlight--
    return 'sent'
  }
  await Promise.all([f.drain(),f.drain()])
  assert.equal(peak,1)
  assert.equal(calls,96)
  await new Fleet(new Accounts(a.root,now),{now,launch:()=>calls++}).drain()
  assert.equal(calls,96)
  t.diagnostic('模拟调度前后 JS 堆差值（KiB） '+Math.round((process.memoryUsage().heapUsed-before)/1024))
})
test('管理页切换独立 Edge，拒绝重复或不明确身份，返回后保留本机设置和当日锁',{timeout:70000},async t=>{
  const a=fixture(t)
  storage(a.root).write({jobs:[job(11)],days:{[job(11).id]:clock().day},logs:[]})
  const original=readFileSync(join(a.root,'state.json'),'utf8')
  let pageHtml=html,app
  const open=async()=>{
    app=await start(a.root,{headless:true,schedule:false,configure:ctx=>ctx.route(CHAT,r=>r.fulfill({contentType:'text/html',body:pageHtml}))})
    app.panel.setDefaultTimeout(10000)
    await app.panel.locator('#account-select option').first().waitFor({state:'attached'})
    return app.panel
  }
  const switchTo=async id=>{
    await app.panel.locator('#account-select').selectOption(id)
    await app.panel.locator('#yes').click()
    assert.equal(await app.closed,'switch')
    return open()
  }
  try {
    let p=await open()
    await p.evaluate(()=>localStorage.setItem('marker','alpha'))
    await p.locator('#account-open').click()
    await p.getByText('验证身份',{exact:true}).click()
    await p.locator('#account-new:enabled').click()
    await p.locator('#alias').fill('模拟乙')
    await p.locator('#account-save').click()
    await p.locator('#account-list article').nth(1).waitFor()
    await p.setViewportSize({width:320,height:650})
    assert.ok(await p.locator('#accounts').evaluate(el=>el.scrollWidth<=el.clientWidth))
    await p.locator('#account-close').click()
    const id=new Accounts(a.root).data.items[1].id
    p=await switchTo(id)
    assert.equal(await p.evaluate(()=>localStorage.getItem('marker')),null)
    assert.equal(app.service.data.jobs.length,0)
    assert.match((await p.evaluate(()=>window.shihuo('bind'))).error,/验证/)
    await assert.rejects(app.fleet.manage({op:'verify'}),/已绑定/)
    pageHtml=html.replace('0:1:11:99','0:1:11:22')
    await assert.rejects(app.service.chat.verifyLogin([]),LoginRequired)
    pageHtml=html.replaceAll('0:1:11:','0:1:44:')
    await app.fleet.manage({op:'verify'})
    assert.equal(app.service.chat.owner,'44')
    assert.equal(app.fleet.accounts.current.paused,true)
    pageHtml=html
    let reserved=false
    await assert.rejects(app.service.chat.process(job(44),clock().day,false,()=>{reserved=true}),LoginRequired)
    assert.equal(reserved,false)
    p=await switchTo('main')
    assert.equal(await p.evaluate(()=>localStorage.getItem('marker')),'alpha')
    assert.equal(readFileSync(join(a.root,'state.json'),'utf8'),original)
    assert.equal(await app.service.tick(),undefined)
  }finally{await app?.context.close()}
})
test('待机轮流打开隔离 Edge，关闭后再启动下一个，无任务不打开',{timeout:40000},async t=>{
  const a=fixture(t)
  a.bind('main','11')
  const id=add(a)
  seed(a,'main',[job(11)])
  seed(a,id,[job(44)])
  a.mode(true)
  const opened=[]
  let live=0
  for(let pass=0;pass<2;pass++){
    const c=new AbortController()
    await standbyLoop(a.root,c.signal,{wait:()=>c.abort(),configure:async(ctx,key)=>{
      opened.push(key)
      assert.equal(++live,1)
      ctx.once('close',()=>live--)
      await ctx.route(CHAT,r=>r.fulfill({contentType:'text/html',body:key==='main'?html:html.replaceAll('0:1:11:','0:1:44:')}))
    }})
  }
  assert.deepEqual(opened,['main',id])
  assert.equal(live,0)
  for(const key of opened)assert.equal(storage(a.dir(key)).load().jobs[0].lastRun.kind,'sent')
})

test('桌面切换不进入待机，启动失败回退到原管理页',{timeout:45000},async t=>{
  const {runDesktop}=await import('../src/desktop.js')
  const {PassThrough}=await import('node:stream')
  const a=fixture(t)
  a.bind('main','11')
  const id=add(a)
  const input=new PassThrough()
  const visited=[],alerts=[]
  let failure,attempt=0
  await runDesktop(a.root,{headless:true,trayInput:input,alert:x=>alerts.push(x),
    start:async(dir,opts)=>{
      if(++attempt===2)throw Error('模拟目标浏览器占用')
      return start(dir,{...opts,schedule:false})
    },
    standbyLoop:assert.fail,
    onPanel:app=>{
      visited.push(app.fleet.accounts.current.id)
      if(visited.length===3)return input.write('exit\n')
      app.panel.evaluate(id=>window.shihuo('account',{op:'switch',id,confirmed:true}),id)
        .then(result=>{if(result.error)throw Error(result.error)})
        .catch(e=>{if(!app.panel.isClosed()){failure=e;input.write('exit\n')}})
    }
  })
  if(failure)throw failure
  assert.deepEqual(visited,['main','main',id])
  assert.deepEqual(alerts,['switch'])
  assert.equal(new Accounts(a.root).data.current,id)
})
