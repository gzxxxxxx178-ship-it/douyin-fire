import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Douyin } from './chat.js'
import { Notice, Scheduler, storage } from './scheduler.js'

const home = 'https://shihuo.invalid/'
const assets = new Map([['', 'index.html'], ['style.css','style.css'], ['app.js','app.js'], ['fire.svg','fire.svg']])

export async function start(dir, {headless = false, configure, schedule = true} = {}) {
  mkdirSync(dir, {recursive: true})
  const store = storage(dir)
  store.load()
  const context = await chromium.launchPersistentContext(join(dir,'Edge'), {
    channel: 'msedge', headless, chromiumSandbox:true, viewport: null, timezoneId: 'Asia/Shanghai',
    args: ['--window-size=1180,880', '--no-first-run'], serviceWorkers: 'block'
  })
  try {
    if (configure) await configure(context)
    const panel = context.pages()[0] ?? await context.newPage()
    const service = new Scheduler(store, new Douyin(context))
    await panel.route('**/*', route => {
      const url = route.request().url()
      const file = url.startsWith(home) && assets.get(url.slice(home.length))
      if (!file) return route.abort()
      return route.fulfill({path: fileURLToPath(new URL('../ui/' + file, import.meta.url)),
        headers: {'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}})
    })
    await panel.exposeBinding('shihuo', async ({frame}, op, input) => {
      if (frame !== panel.mainFrame() || frame.url() !== home) return {error:'请求来源无效。'}
      try { return {value: await service.action(op, input)} }
      catch (err) { return {error: err instanceof Notice ? err.message : '操作失败，请检查网络、登录或页面状态。'} }
    })
    await panel.goto(home)
    await panel.bringToFront()
    const timer = schedule && setInterval(() => {
      service.tick().catch(() => { service.fault = true })
    }, 10000)
    panel.on('close', () => {
      clearInterval(timer)
      context.close().catch(() => {})
    })
    context.on('close', () => clearInterval(timer))
    return { context, panel, service }
  } catch (error) {
    await context.close()
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = join(process.env.LOCALAPPDATA || process.cwd(), 'Shihuo')
  try {
    await start(dir)
    console.log('拾火正在运行。关闭管理页或此窗口将停止调度。')
  } catch {
    console.error('启动失败。请检查是否已打开拾火、Edge 是否可用，以及以下目录中的设置是否完整。', dir)
    process.exitCode = 1
  }
}
