import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { storage } from '../src/scheduler.js'
import { start } from '../src/main.js'

const dir = mkdtempSync(join(tmpdir(),'shihuo-demo-'))
const day = '2000-03-15'
const names = ['小满','阿川','月白']
const jobs = names.map((name,i)=>({
  id:'0:1:10:'+ (20+i),name,day,enabled:i!==2,checked:true,skip:true,
  message:['今天过得怎么样？','晚安，明天见！','周末一起去爬山吗？'][i],
  time:['20:00','21:30','22:00'][i],start:day,
  lastCheck:{day,time:'19:05',result:i===1?'skip':'ready',
    detail:i===1?'试运行通过，今天已发过，会跳过。':'试运行通过，未输入或发送消息。'}
}))
const logs=jobs.map(j=>({name:j.name,day,time:'19:05',kind:'check',detail:j.lastCheck.detail})).reverse()
storage(dir).write({jobs,logs,days:{}})
const app = await start(dir,{headless:true,schedule:false,allowStandby:true,startup:async ()=>'on',
  updater:{status:async()=>({status:'current'})}})
try {
  app.service.now=()=>Date.parse(day+'T19:08:00+08:00')
  await app.panel.setViewportSize({width:1176,height:1120})
  await app.panel.reload()
  await app.panel.locator('.job').first().waitFor()
  await app.panel.locator('#startup[aria-checked="true"]').waitFor()
  await app.panel.locator('#check-update:enabled').waitFor()
  await app.panel.screenshot({path:'docs/panel.png',fullPage:true,animations:'disabled'})
} finally {
  await app.context.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})
}
