import { createServer, createConnection } from 'node:net'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

// A second launch only wakes this profile. No data or commands cross the pipe.
export async function claimProfile(dir, wake) {
  const profile = resolve(dir)
  const key = process.platform === 'win32' ? profile.toLowerCase() : profile
  const name = 'shihuo-' + createHash('sha256').update(key).digest('hex').slice(0,24)
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(),name)
  const server = createServer(socket => {
    socket.on('error',()=>{})
    socket.end()
    wake()
  })
  server.listen(path)
  try {
    await once(server,'listening')
    return server
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e
    const socket = createConnection(path)
    try { await once(socket,'connect') } finally { socket.destroy() }
    return null
  }
}

export async function runDesktop(dir,{start,standbyLoop,standby=false,headless=false,onPanel,onSleep,configure}) {
  let active, controller
  const wake = () => {
    if (controller) controller.abort()
    else if (active) active.panel.bringToFront().catch(()=>{})
  }
  const server = await claimProfile(dir,wake)
  if (!server) return
  const terminal = process.stdin.isTTY
  if (terminal) process.stdin.on('data',wake)
  try {
    for (;;) {
      if (standby) {
        console.log('省内存待机中。保留此窗口，按回车或再次启动拾火可恢复管理页。')
        controller = new AbortController()
        onSleep?.()
        await standbyLoop(dir,controller.signal,{configure})
        controller = undefined
      }
      active = await start(dir,{headless,configure,allowStandby:true})
      console.log('拾火正在运行。关闭管理页或此窗口将停止调度。')
      onPanel?.(active)
      standby = await active.closed
      active = undefined
      if (!standby) break
    }
  } finally {
    if (terminal) {
      process.stdin.off('data',wake)
      process.stdin.pause()
    }
    server.close()
  }
}
