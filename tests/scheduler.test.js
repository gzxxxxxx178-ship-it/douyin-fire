import test from 'node:test'
import assert from 'node:assert/strict'
import { Scheduler, clock, validate, storage } from '../src/scheduler.js'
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
