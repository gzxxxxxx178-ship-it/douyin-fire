import { exportPlans } from './migration.js'
import { mkdirSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runDesktop } from './desktop.js'
import { updates } from './updates.js'
import { progress, reporter } from './progress.js'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Douyin } from './chat.js'
import { Notice, Scheduler, storage } from './scheduler.js'

const home = 'https://shihuo.invalid/'
const assets = new Map([['', 'index.html'], ['style.css','style.css'], ['app.js','app.js'], ['fire.svg','fire.svg'],['management.js','management.js'],['theme.js','theme.js']])
const launcher = fileURLToPath(new URL('../Shihuo.exe',import.meta.url))

export async function loginStartup(action) {
  if (!['status','enable','disable'].includes(action)) throw new Notice('自启动操作无效。')
  const {stdout} = await promisify(execFile)(launcher,['--login-startup',action],{
    windowsHide:true, timeout:8000, maxBuffer:4096
  })
  const state = stdout.trim()
  if (!['on','off','moved','missing','conflict'].includes(state)) throw new Error('Unknown startup status')
  return state
}

async function browser(dir, headless, configure) {
  const { chromium } = await import('playwright-core')
  const context = await chromium.launchPersistentContext(join(dir,'Edge'), {
    channel:'msedge', headless, chromiumSandbox:true, viewport:null, timezoneId:'Asia/Shanghai',
    // Keep this dedicated Edge instance from registering individual tabs with
    // Windows. Closing a persistent context can leave stale Alt+Tab entries.
    args:['--window-size=1180,880','--no-first-run','--disable-features=msWindowTabManagerPublic'],
    serviceWorkers:'block'
  })
  try {
    if (configure) await configure(context)
    return context
  } catch (error) {
    await context.close()
    throw error
  }
}

export async function start(dir, {headless = false, configure, schedule = true, allowStandby = false, startup, alert, updater, report, attach} = {}) {
  mkdirSync(dir, {recursive:true})
  const store = storage(dir)
  const context = await browser(dir,headless,configure)
  try {
    const panel = context.pages()[0] ?? await context.newPage()
    let standby = false
    let settingStartup = false
    let pending = false
    // Coalesce a state transition and its log into one invalidation.
    const changed = () => {
      publish()
      if (pending || standby || panel.isClosed()) return
      pending = true
      setImmediate(() => {
        pending = false
        if (!standby && !panel.isClosed()) {
          panel.evaluate(() => window.dispatchEvent(new Event('shihuo:change'))).catch(()=>{})
        }
      })
    }
    const service = new Scheduler(store, new Douyin(context), Date.now, changed, alert)
    const publish=reporter(service,report,!!attach)
    attach?.(service)
    publish()
    // Finish persisting the last result before another scheduler reads the file.
    const operations=new Set()
    function track(promise) {
      operations.add(promise)
      return promise.finally(()=>operations.delete(promise))
    }
    const closed = new Promise(resolve => context.once('close',async () => {
      service.closing=true
      clearTimeout(timer)
      await Promise.allSettled([...operations])
      resolve(standby)
    }))
    let timer
    await panel.route('**/*', route => {
      const url = route.request().url()
      const file = url.startsWith(home) && assets.get(url.slice(home.length))
      if (!file) return route.abort()
      return route.fulfill({path: fileURLToPath(new URL('../ui/' + file, import.meta.url)),
        headers: {'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}})
    })
    await panel.exposeBinding('shihuo', async ({frame}, op, input) => {
      if (frame !== panel.mainFrame() || frame.url() !== home) return {error:'请求来源无效。'}
      if (standby || service.closing) return {error:'正在进入待机。'}
      if (op==='updates' && updater) {
        return {value:await (input==='check' ? updater.check(true) : updater.status())}
      }
      if (op==='exportPlans') {
        try { return {value:exportPlans(dir,service.data)} }
        catch (error) { return {error:error instanceof Notice ? error.message : '无法导出计划。'} }
      }
      if (op==='showExports') {
        try {
          await promisify(execFile)(join(process.env.SystemRoot,'explorer.exe'),[join(dir,'exports')],{timeout:5000})
        } catch (error) {
          // Explorer may hand the request off to an existing window.
          if (error.code!==1) return {error:'请在文件资源管理器中打开导出目录。'}
        }
        return {value:true}
      }
      if (op === 'loginStartup') {
        if (!startup || !['status','enable','disable'].includes(input)) return {error:'自启动操作无效。'}
        if (settingStartup) return {error:'正在更新自启动设置。'}
        settingStartup = true
        try { return {value:await startup(input)} }
        catch { return {error:'无法访问自启动设置，请检查启动器和 Windows 启动文件夹权限。'} }
        finally { settingStartup = false }
      }
      if (op === 'standby') {
        if (!allowStandby || settingStartup || service.busy || service.fault) return {error:'当前无法待机，请等任务结束后再试。'}
        standby = true
        service.closing = true
        clearTimeout(timer)
        setImmediate(() => context.close().catch(()=>{}))
        return {}
      }
      try {
        const value = await track(service.action(op,input))
        if (op === 'status') {
          value.summary=progress(service,value.jobs)
          value.allowStandby = allowStandby
          value.hasStartup = !!startup
          value.hasUpdates = !!updater
        }
        return {value}
      } catch (err) { return {error: err instanceof Notice ? err.message : '操作失败，请检查网络、登录或页面状态。'} }
    })
    // Playwright defaults to emulated light mode. Only the panel should
    // follow the actual browser/OS preference.
    await panel.emulateMedia({colorScheme:null})
    await panel.goto(home)
    await panel.bringToFront()
    const poll = async () => {
      try { await track(service.drain()) }
      catch { service.fault = true; changed() }
      publish()
      if (!service.closing && !standby && !service.fault) {
        timer = setTimeout(poll, nextPoll(service, 10000))
      }
    }
    if (schedule) timer = setTimeout(poll, 10000)
    panel.on('close', () => {
      service.closing=true
      clearTimeout(timer)
      context.close().catch(() => {})
    })
    return {context, panel, service, closed}
  } catch (error) {
    await context.close()
    throw error
  }
}

function nextPoll(service, interval) {
  const remaining = service.retryAfter - service.now()
  return remaining > 0 ? Math.min(interval, remaining) : interval
}

// Standby never opens the panel. The browser only exists while due jobs run.
export async function standbyLoop(dir, signal, {configure, now = Date.now, wait, alert, report, attach} = {}) {
  const {setTimeout:delay} = await import('node:timers/promises')
  let interrupt
  const sleep = wait ?? (ms => delay(ms, undefined, {signal:AbortSignal.any([signal,interrupt.signal])}).catch(err=>{
    if (err.name !== 'AbortError') throw err
  }))
  let context
  const chat = {async process(...args) {
    context ??= await browser(dir,true,configure)
    return new Douyin(context).process(...args)
  }}
  const service = new Scheduler(storage(dir,now),chat,now,()=>publish(),alert)
  const publish=reporter(service,report,!!attach)
  attach?.(service,()=>interrupt?.abort())
  while (!signal.aborted) {
    interrupt=new AbortController()
    publish()
    try {
      await service.drain(signal)
    } finally {
      if (context) await context.close()
      context = undefined
    }
    if (signal.aborted) break
    if (service.fault) throw new Notice('待机调度失败。')
    if (!interrupt.signal.aborted) await sleep(nextPoll(service, 60000 - (now() % 60000)))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = join(process.env.LOCALAPPDATA || process.cwd(), 'Shihuo')
  try {
    const alert=kind=>console.log('alert:'+kind)
    const updater=updates(dir,alert)
    const report=process.argv.includes('--tray') ? line=>console.log(line) : undefined
    await runDesktop(dir, {start:(dir,opts)=>start(dir,{...opts,startup:loginStartup,alert,updater,report}),
      updater,alert,report,
      standbyLoop:(dir,signal,opts)=>standbyLoop(dir,signal,{...opts,report}),
      standby:process.argv.includes('--standby'),
      trayInput:process.argv.includes('--tray') ? process.stdin : undefined})
  } catch {
    console.error('启动或运行失败。请检查 Edge 安装、是否已有实例和配置目录。',dir)
    process.exitCode = 1
  }
}
