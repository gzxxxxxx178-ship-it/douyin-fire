export function clock(now = Date.now()) {
  const stamp = new Date(now + 8 * 3600000).toISOString()
  return { day: stamp.slice(0, 10), time: stamp.slice(11, 16),
    tomorrow: new Date(now + 32 * 3600000).toISOString().slice(0, 10) }
}

export class Notice extends Error {}
export class LoginRequired extends Notice {
  constructor() { super('请打开抖音聊天重新登录，核对后再试。') }
}
export class NetworkUnavailable extends Notice {
  constructor() { super('暂时无法连接抖音聊天页。') }
}
export const requireThat = (ok, reason) => { if (!ok) throw new Notice(reason) }
