import { mkdirSync } from 'node:fs'
import { runDesktop } from './desktop.js'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Douyin } from './chat.js'
import { Notice, Scheduler, storage } from './scheduler.js'

const home = 'https://shihuo.invalid/'
const assets = new Map([['', 'index.html'], ['style.css','style.css'], ['app.js','app.js'], ['fire.svg','fire.svg']])

async function browser(dir, headless, configure) {
  const { chromium } = await import('playwright-core')
  const context = await chromium.launchPersistentContext(join(dir,'Edge'), {
    channel:'msedge', headless, chromiumSandbox:true, viewport:null, timezoneId:'Asia/Shanghai',
    args:['--window-size=1180,880','--no-first-run'], serviceWorkers:'block'
  })
  try {
    if (configure) await configure(context)
    return context
  } catch (error) {
    await context.close()
    throw error
  }
}

export async function start(dir, {headless = false, configure, schedule = true, allowStandby = false} = {}) {
  mkdirSync(dir, {recursive:true})
  const store = storage(dir)
  const context = await browser(dir,headless,configure)
  try {
    const panel = context.pages()[0] ?? await context.newPage()
    let standby = false
    let pending = false
    // Coalesce a state transition and its log into one invalidation.
    const changed = () => {
      if (pending || standby || panel.isClosed()) return
      pending = true
      setImmediate(() => {
        pending = false
        if (!standby && !panel.isClosed()) {
          panel.evaluate(() => window.dispatchEvent(new Event('shihuo:change'))).catch(()=>{})
        }
      })
    }
    const service = new Scheduler(store, new Douyin(context), Date.now, changed)
    const closed = new Promise(resolve => context.once('close', () => resolve(standby)))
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
      if (standby) return {error:'正在进入待机。'}
      if (op === 'standby') {
        if (!allowStandby || service.busy || service.fault) return {error:'当前无法待机，请等任务结束后再试。'}
        standby = true
        clearInterval(timer)
        setImmediate(() => context.close().catch(()=>{}))
        return {}
      }
      try {
        const value = await service.action(op,input)
        if (op === 'status') value.allowStandby = allowStandby
        return {value}
      } catch (err) { return {error: err instanceof Notice ? err.message : '操作失败，请检查网络、登录或页面状态。'} }
    })
    await panel.goto(home)
    await panel.bringToFront()
    if (schedule) timer = setInterval(() => {
      service.tick().catch(() => { service.fault = true; changed() })
    }, 10000)
    panel.on('close', () => {
      clearInterval(timer)
      context.close().catch(() => {})
    })
    context.on('close', () => clearInterval(timer))
    return {context, panel, service, closed}
  } catch (error) {
    await context.close()
    throw error
  }
}

// Standby never opens the panel. The browser only exists while due jobs run.
export async function standbyLoop(dir, signal, {configure, now = Date.now, wait} = {}) {
  const {setTimeout:delay} = await import('node:timers/promises')
  const sleep = wait ?? (ms => delay(ms, undefined, {signal}).catch(err=>{
    if (err.name !== 'AbortError') throw err
  }))
  let context
  const chat = {async process(...args) {
    context ??= await browser(dir,true,configure)
    return new Douyin(context).process(...args)
  }}
  const service = new Scheduler(storage(dir),chat,now)
  while (!signal.aborted) {
    try {
      while (!signal.aborted && await service.tick()) {
        // Reuse one browser for simultaneous tasks. Each job has a fresh tab.
      }
    } finally {
      if (context) await context.close()
      context = undefined
    }
    if (signal.aborted) break
    if (service.fault) throw new Notice('待机调度失败。')
    await sleep(60000 - (now() % 60000))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = join(process.env.LOCALAPPDATA || process.cwd(), 'Shihuo')
  try {
    await runDesktop(dir, {start,standbyLoop,standby:process.argv.includes('--standby'),
      trayInput:process.argv.includes('--tray') ? process.stdin : undefined})
  } catch {
    console.error('启动或运行失败。请检查 Edge 安装、是否已有实例和配置目录。',dir)
    process.exitCode = 1
  }
}
