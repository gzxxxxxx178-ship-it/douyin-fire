import { createServer, createConnection } from 'node:net'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { once } from 'node:events'

// This pipe only supports bringing the panel back. Exit stays on private stdin.
export async function claimProfile(dir, wake, bringForward = true) {
  const profile = resolve(dir)
  const key = process.platform === 'win32' ? profile.toLowerCase() : profile
  const name = 'shihuo-' + createHash('sha256').update(key).digest('hex').slice(0,24)
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(),name)
  const server = createServer(socket => {
    socket.on('error',()=>{})
    socket.setTimeout(2000, () => socket.destroy())
    socket.once('data', data => {
      if (data.toString() === 'wake') wake()
      socket.end()
    })
  })
  server.listen(path)
  try {
    await once(server,'listening')
    return server
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e
    const socket = createConnection(path)
    try {
      await once(socket,'connect')
      socket.end(bringForward ? 'wake' : '')
      await once(socket,'close')
    } finally { socket.destroy() }
    return null
  }
}

export async function runDesktop(dir,{start,standbyLoop,standby=false,headless=false,onPanel,onSleep,configure,trayInput,updater,alert}) {
  let active, controller
  let exiting = false
  const wake = () => {
    if (exiting) return
    if (controller) controller.abort()
    else if (active) active.panel.bringToFront().catch(()=>{})
  }
  const server = await claimProfile(dir,wake,!standby)
  if (!server) return
  const quit = () => {
    if (exiting) return
    exiting = true
    controller?.abort()
    active?.context.close().catch(()=>{})
  }
  const input = trayInput && createInterface({input:trayInput,terminal:false})
  const stopUpdates=updater?.start()
  input?.on('line', line => {
    if (line === 'wake') wake()
    if (line === 'exit') quit()
  })
  input?.on('close',quit)
  const terminal = !input && process.stdin.isTTY
  if (terminal) process.stdin.on('data',wake)
  try {
    while (!exiting) {
      if (standby) {
        console.log(input ? 'standby' : '省内存待机中。保留此窗口，按回车或再次启动拾火可恢复管理页。')
        controller = new AbortController()
        onSleep?.()
        await standbyLoop(dir,controller.signal,{configure,alert})
        controller = undefined
        if (exiting) break
      }
      active = await start(dir,{headless,configure,allowStandby:true})
      if (exiting) {
        await active.context.close()
        break
      }
      console.log(input ? 'panel' : '拾火正在运行。关闭管理页将进入待机，关闭此终端将停止调度。')
      onPanel?.(active)
      const requested = await active.closed
      standby = true
      active = undefined
      if (!requested && !exiting && input) console.log('panel-closed')
    }
  } finally {
    stopUpdates?.()
    input?.off('close',quit)
    input?.close()
    trayInput?.destroy()
    if (terminal) {
      process.stdin.off('data',wake)
      process.stdin.pause()
    }
    server.close()
  }
}
