import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { start } from '../src/main.js'
import { clock } from '../src/scheduler.js'
import { CHAT } from '../src/chat.js'

test('Edge 管理页与模拟单聊', {timeout:90000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shihuo-edge-'))
  const html = readFileSync(new URL('./chat.html',import.meta.url),'utf8')
  const actions = []
  let mode = 'normal'
  const {context, panel:p, service} = await start(dir, { headless:true, schedule:false, configure:async context => {
    await context.route('**/*', route => route.request().url() === CHAT ?
      route.fulfill({contentType:'text/html',body:html.replace('<meta', '<html data-mode="'+mode+'"><meta')}) : route.abort())
    context.on('console', msg => {
      if (/^(send|input):/.test(msg.text())) actions.push(msg.text())
    })
  }})
  t.after(async () => {
    await context.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})
  })
  const id = '0:1:11:22'
  const now = Date.now()
  const midnight = Date.parse(clock(now).day+'T00:00:00+08:00')
  service.now = () => midnight + 3600000
  p.setDefaultTimeout(10000)
  await p.setViewportSize({width:1180,height:820})
  const click = name => p.getByRole('button',{name,exact:true}).click()
  await t.test('读取同名好友中的指定单聊并保存，试运行不输入', async () => {
    const {version} = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'))
    assert.equal(await p.locator('.sub').innerText(), '抖音续火助手 · ' + version)
    await click('添加好友')
    const [chat] = await Promise.all([context.waitForEvent('page'), p.locator('#login').click()])
    await chat.locator('[data-e2e="conversation-item"]').first().waitFor()
    await p.bringToFront()
    await click('读取当前单聊')
    await p.locator('#save:enabled').waitFor()
    await p.locator('#message').fill('晚上好')
    await click('保存计划')
    await p.locator('.job').waitFor()
    assert.equal(service.status().jobs[0].id,id)
    assert.equal(await p.getByRole('button',{name:'启动',exact:true}).isDisabled(),true)
    await click('试运行')
    await p.locator('.event.check').waitFor()
    assert.deepEqual(actions,[])
    await click('启动')
    await click('确认启动')
    await p.locator('.job button:enabled').filter({hasText:'暂停'}).waitFor()
    await p.screenshot({path:'test-results/plan.png'})
  })
  if (!service.status().jobs[0]?.enabled) return
  const job = service.status().jobs[0]
  await t.test('忽略网页零宽占位符，保留文字和图片草稿',async () => {
    const probe = () => service.chat.process(job,clock(now).day,true)
    mode='caret'
    assert.equal(await probe(),'ready')
    for (mode of ['mixedDraft','imageDraft']) await assert.rejects(probe(),/草稿/)
    assert.deepEqual(actions,[])
  })
  await t.test('秒级记录也查重，异常时间不输入，输入后出现图片不点击',async () => {
    const attempt=()=>service.chat.process({...job,skip:true},clock(now).day,false,()=>{})
    mode='seconds'
    assert.equal(await attempt(),'skip')
    for (mode of ['future','zero']) await assert.rejects(attempt(),/时间/)
    assert.deepEqual(actions,[])
    mode='lateImage'
    await assert.rejects(attempt(),/草稿/)
    assert.deepEqual(actions.splice(0),['input:晚上好'])
  })
  await t.test('初始未选中，标题接收指针事件，选中和消息分批加载',async () => {
    mode='delayed'
    assert.equal(await service.chat.process(job,clock(now).day,true),'ready')
    assert.deepEqual(actions,[])
  })
  await t.test('列表重排后按编号重新定位，选不中时明确报错且不输入',async () => {
    mode='rerender'
    assert.equal(await service.chat.process(job,clock(now).day,true),'ready')
    mode='blocked'
    await assert.rejects(service.chat.process(job,clock(now).day,true),/未能选中目标单聊/)
    assert.deepEqual(actions,[])
  })
  await t.test('到点只发给选中会话，核对回显，第二次跳过调度', async () => {
    mode='normal'
    service.now = () => midnight + 22*3600000
    const receipt = await service.tick()
    assert.equal(receipt.kind,'sent',receipt.detail)
    assert.equal(service.status().logs.some(l => l.kind === 'pending'),false)
    await service.tick()
    assert.deepEqual(actions,['input:晚上好','send:0:1:11:22:晚上好'])
    actions.length = 0
  })
  await t.test('当天已有消息不输入，草稿不覆盖，输入时切换会话不点击',async () => {
    mode='skip'
    const attempt = () => service.chat.process(job,clock(now).day,false,()=>{})
    assert.equal(await attempt(),'skip')
    mode='draft'
    await assert.rejects(attempt(),/草稿/)
    assert.deepEqual(actions,[])
    mode='switch'
    await assert.rejects(attempt(),/会话已切换/)
    assert.deepEqual(actions,['input:晚上好'])
  })
  await t.test('只有旧的同文案重排时不确认成功，也不重复点击', async () => {
    mode='oldMatch'
    actions.length = 0
    await assert.rejects(service.chat.process({...job,skip:false},clock(now).day,false,()=>{}),/发送结果不明确/)
    assert.deepEqual(actions,['input:晚上好','send:0:1:11:22:晚上好'])
  })
  await t.test('暂停、编辑与删除', async () => {
    await click('暂停')
    await p.locator('.job button:enabled').filter({hasText:'启动'}).waitFor()
    await click('编辑')
    await p.locator('#message').fill('你好')
    await click('保存计划')
    await p.locator('#jobs .state').filter({hasText:'待试运行'}).waitFor()
    await click('删除')
    await p.locator('#yes').click()
    await p.locator('#empty').waitFor()
    assert.equal(service.status().jobs.length,0)
  })
})

test('单次发送弹窗可以取消，临时改文案后仅发送一次', {timeout:45000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shihuo-once-'))
  const html = readFileSync(new URL('./chat.html',import.meta.url),'utf8')
  const actions = []
  const {context, panel:p, service} = await start(dir, { headless:true, schedule:false, configure:async ctx => {
    await ctx.route('**/*', route => route.request().url() === CHAT ?
      route.fulfill({contentType:'text/html',body:html.replace('<meta','<html data-mode="skip"><meta')}) : route.abort())
    ctx.on('console', msg => { if (/^(send|input):/.test(msg.text())) actions.push(msg.text()) })
  }})
  t.after(async () => {
    await context.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})
  })
  p.setDefaultTimeout(10000)
  await p.setViewportSize({width:1100,height:820})
  await service.action('open')
  const target = await service.action('bind')
  await service.action('save',{id:target.id,time:'21:00',message:'计划文案',skip:true})
  await p.bringToFront()
  const click = name => p.getByRole('button',{name,exact:true}).click()
  await click('发送一次')
  assert.equal(await p.locator('#recipient').innerText(),'发给「小雨」')
  assert.equal(await p.locator('#once-message').inputValue(),'计划文案')
  await p.locator('#once-message').fill('取消的文案')
  await click('取消')
  assert.equal(service.status().logs.length,0)
  await click('发送一次')
  await click('确认发送')
  await p.locator('.event.skip').waitFor()
  assert.deepEqual(actions,[])
  await click('发送一次')
  await p.locator('#once-message').fill('临时问候')
  await p.locator('#once-skip').uncheck()
  await p.screenshot({path:'test-results/once.png'})
  await click('确认发送')
  await p.locator('.event.sent').waitFor()
  assert.equal(await p.getByRole('button',{name:'今日已处理'}).isDisabled(),true)
  assert.deepEqual(actions,['input:临时问候','send:0:1:11:22:临时问候'])
  const state = service.status()
  assert.equal(state.jobs[0].message,'计划文案')
  assert.equal(state.jobs[0].skip,true)
  assert.equal(state.jobs[0].enabled,false)
  assert.equal(state.jobs[0].checked,false)
  assert.equal(JSON.stringify(state).includes('临时问候'),false)
})

test('管理页五个计划的全部试运行、独立试运行、批量和分别启停', {timeout:65000}, async t=>{
  const dir = mkdtempSync(join(tmpdir(), 'shihuo-batch-'))
  const {context,panel:p,service} = await start(dir,{headless:true,schedule:false})
  t.after(async () => {
    await context.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})
  })
  const checked=[]
  service.chat.process=async (job,day,check) => {
    if (!check) throw Error('unexpected send')
    checked.push(job.id)
    return checked.length<=3 ? 'skip' : 'ready'
  }
  const names=['小雨','向日葵','阿晴','棉花糖','小陈']
  for (const [i,name] of names.entries()) {
    const item={id:'0:1:1:'+(i+2),name,time:'2'+i%4+':00',message:'今天过得怎么样？',skip:true}
    service.chat.current=async()=>item
    await service.action('bind')
    await service.action('save',item)
  }
  await p.setViewportSize({width:1180,height:900})
  p.setDefaultTimeout(8000)
  const button=(el,name)=>el.getByRole('button',{name,exact:true})
  const click=name=>button(p,name).click()
  const active = async n=>p.locator('#active').filter({hasText:String(n)}).waitFor()
  await click('全部试运行')
  await p.locator('#progress').filter({hasText:'已检查 5 位 · 可发送 2 · 今日会跳过 3 · 失败 0'}).waitFor()
  assert.equal(checked.length,5)
  assert.equal(new Set(checked).size,5)
  await active(0)
  await click('一键启动')
  await active(5)
  await click('一键暂停')
  await active(0)
  await p.screenshot({path:'test-results/batch.png'})
  for(let i=0;i<5;i++){
    const row=p.locator('.job').nth(i)
    await button(row,'试运行').click()
    await row.locator('.result.ready').waitFor()
    await button(row,'启动').click()
    await click('确认启动')
    await active(1)
    assert.equal(service.status().jobs[i].enabled,true)
    await button(row,'暂停').click()
    await active(0)
    assert.equal(service.status().jobs[i].enabled,false)
  }
  assert.equal(checked.length,10)
  assert.deepEqual(checked.slice(5),checked.slice(0,5))
  await p.setViewportSize({width:375,height:850})
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
})

test('全部发送一次点击 SVG 发送控件、倒计时取消、网页已发跳过及不同文案', {timeout:45000}, async t=>{
  const dir = mkdtempSync(join(tmpdir(),'shihuo-send-'))
  const html = readFileSync(new URL('./chat.html',import.meta.url),'utf8')
    .replace('<meta', '<html data-mode="svg"><meta')
    .replace("if(mode==='skip')", "if(current===ids[1])")
  const actions=[]
  const {context,panel:p,service}=await start(dir,{headless:true,schedule:false,configure:async ctx=>{
    await ctx.route('**/*',route=>route.request().url()===CHAT ?
      route.fulfill({contentType:'text/html',body:html}) : route.abort())
    ctx.on('console',msg=>{ if (/^(send|input):/.test(msg.text())) actions.push(msg.text()) })
  }})
  t.after(async()=>{
    await context.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})
  })
  for(const [id,name,message] of [['0:1:11:22','小雨','今天发过'],['0:1:11:99','云朵','早上好']]){
    const item = {id,name,message,time:'21:00',skip:false}
    service.chat.current=async()=>item
    await service.action('bind')
    await service.action('save',item)
  }
  await p.setViewportSize({width:1180,height:900})
  p.setDefaultTimeout(16000)
  const click=name=>p.getByRole('button',{name,exact:true}).click()
  await click('全部发送一次')
  await p.locator('#countdown').waitFor()
  assert.equal(await p.locator('#recipients .recipient').count(),2)
  await click('取消发送')
  await p.locator('#countdown').waitFor({state:'hidden'})
  assert.equal(service.status().batch,null)
  assert.deepEqual(actions,[])
  await click('全部发送一次')
  await p.locator('#stop-batch').waitFor()
  await p.locator('#progress').filter({hasText:'本轮结束 2 / 2 · 网页已显示 1 · 跳过 1 · 待核对 0'}).waitFor()
  assert.deepEqual(actions,['input:早上好','send:0:1:11:99:早上好'])
  assert.equal(service.status().jobs.some(j=>j.enabled||j.skip),false)
  await p.screenshot({path:'test-results/send-all.png'})
  await click('全部发送一次')
  await p.locator('#progress').filter({hasText:'本轮结束 2 / 2 · 网页已显示 0 · 跳过 2'}).waitFor()
  assert.equal(actions.length,2)
})
