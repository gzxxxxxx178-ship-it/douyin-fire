import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { start, standbyLoop } from '../src/main.js'
import { storage } from '../src/scheduler.js'

function measure() {
  const script = `
    $ids = @(${process.pid})
    $pool = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'")
    do {
      $new = @($pool | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids })
      $ids += @($new | ForEach-Object { $_.ProcessId })
    } while ($new.Count)
    $apps = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
    $private = ($apps | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
    $working = ($apps | Measure-Object -Property WorkingSet64 -Sum).Sum
    [pscustomobject]@{edge=$apps.Count-1; privateMiB=[math]::Round($private/1MB,1); workingMiB=[math]::Round($working/1MB,1)} | ConvertTo-Json -Compress`
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script],
    {encoding:'utf8', windowsHide:true}))
}
async function report(label) {
  await wait(3500)
  const samples = []
  for (let i=0; i<3; i++) {
    samples.push(measure())
    await wait(500)
  }
  console.log(label, samples.sort((a,b)=>a.privateMiB-b.privateMiB)[1])
}
const dir=mkdtempSync(join(tmpdir(),'shihuo-perf-'))
const jobs=Array.from({length:5},(_,i)=>({name:'样本'+i,id:'0:1:1:'+(i+2),message:'问候',time:'21:30',skip:true,enabled:false,checked:true,start:''}))
const logs=Array.from({length:50},(_,i)=>({name:'样本'+i%5,day:'2000-03-15',time:'21:30',kind:'check',detail:'模拟试运行通过'}))
storage(dir).write({jobs,logs,days:{}})
async function sampleStandby(label) {
  const controller = new AbortController()
  await standbyLoop(dir, controller.signal, {wait: async () => {
    await report(label)
    controller.abort()
  }})
}
let app
try {
  await sampleStandby('direct standby')
  app=await start(dir,{schedule:false,headless:true,allowStandby:true})
  const p=app.panel
  await p.locator('.job').first().waitFor()
  await p.evaluate(()=>{
    const call=window.shihuo
    window.stats={calls:0,bytes:0}
    window.shihuo=async (...args)=>{
      const result=await call(...args)
      window.stats.calls++
      window.stats.bytes+=new TextEncoder().encode(JSON.stringify(result)).length
      return result
    }
  })
  await report('panel')
  console.log('idle transfer (sample window)', await p.evaluate(()=>window.stats))
  await p.locator('#standby').click()
  await p.locator('#yes').click()
  if (!await app.closed) throw new Error('Standby was not entered')
  await sampleStandby('standby after panel')
} finally {
  await app?.context.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})
}
