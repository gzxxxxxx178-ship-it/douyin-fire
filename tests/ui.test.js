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
    assert.match(await p.locator('.sub').innerText(), /0\.1\.1/)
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
    assert.equal(await p.getByRole('button',{name:'启用'}).isDisabled(),true)
    await click('试运行')
    await p.locator('.event.check').waitFor()
    assert.deepEqual(actions,[])
    await click('启用')
    await click('确认启用')
    await p.getByRole('button',{name:'暂停'}).waitFor()
    await p.screenshot({path:'test-results/plan.png'})
  })
  if (!service.status().jobs[0]?.enabled) return
  const job = service.status().jobs[0]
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
  await t.test('暂停、编辑与删除', async () => {
    await click('暂停')
    await p.getByRole('button',{name:'启用'}).waitFor()
    await click('编辑')
    await p.locator('#message').fill('你好')
    await click('保存计划')
    await p.getByText('待试运行').waitFor()
    await click('删除')
    await p.locator('#yes').click()
    await p.locator('#empty').waitFor()
    assert.equal(service.status().jobs.length,0)
  })
})
