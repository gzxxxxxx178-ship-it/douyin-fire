import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { storage } from '../src/scheduler.js'
import { start } from '../src/main.js'

const dir = mkdtempSync(join(tmpdir(),'shihuo-demo-'))
const day = '2000-03-15'
const names = ['小满','阿川','月白']
const jobs = names.map((name,i)=>({
  id:'0:1:10:'+ (20+i),name,day,enabled:true,checked:true,skip:true,
  message:['今天过得怎么样？','晚安，明天见！','周末一起去爬山吗？'][i],
  time:['18:00','19:00','22:00'][i],start:day,
  ...(i===2?{alternatives:['最近在忙什么？','明天见！'],rotation:'sequence',messageIndex:0}:{}),
  lastRun:i<2?{day,time:i===0?'18:00':'19:00',kind:i===0?'sent':'skip'}:undefined,
  lastCheck:{day,time:'17:50',result:i===1?'skip':'ready',
    detail:i===1?'试运行通过，今天已发过，会跳过。':'试运行通过，未输入或发送消息。'}
}))
const logs=jobs.map((j,i)=>({name:j.name,day,time:i<2?j.time:'17:50',kind:j.lastRun?.kind||'check',
  detail:['网页已显示新消息，请以抖音为准。','已看到你今天发过消息，跳过。',j.lastCheck.detail][i]}))
storage(dir).write({jobs,logs:[logs[1],logs[0],logs[2]],days:{[jobs[0].id]:day,[jobs[1].id]:day}})
const app = await start(dir,{headless:true,schedule:false,allowStandby:true,startup:async ()=>'on',
  updater:{status:async()=>({status:'current'})}})
try {
  app.service.now=()=>Date.parse(day+'T19:08:00+08:00')
  await app.panel.setViewportSize({width:1176,height:1120})
  await app.panel.reload()
  await app.panel.locator('.job').first().waitFor()
  await app.panel.locator('#startup[aria-checked="true"]').waitFor()
  await app.panel.locator('#check-update:enabled').waitFor()
  await app.panel.locator('#theme').selectOption('light')
  await app.panel.screenshot({path:'docs/panel.png',fullPage:true,animations:'disabled'})
  await app.panel.locator('#theme').selectOption('dark')
  await app.panel.screenshot({path:'docs/dark.png',fullPage:true,animations:'disabled'})
  app.service.data.history=Object.fromEntries([1,2,3,2,1,3,2].map((sent,i)=>[
    '2000-03-'+String(15-i).padStart(2,'0'),{sent,skip:(i===0?1:3-sent),failed:0,uncertain:0}
  ]))
  await app.panel.locator('#history-open').click()
  await app.panel.locator('#daily tr').first().waitFor()
  await app.panel.locator('#history').screenshot({path:'test-results/history-demo.png',animations:'disabled'})
} finally {
  await app.context.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})
}
