import { Notice, requireThat } from './scheduler.js'

export const CHAT = 'https://www.douyin.com/chat'

// Runs inside the chat tab. Only identity, eligibility and result flags leave the page.
function inspect({ op, id, message, skip, day, before }) {
  if (location.origin !== 'https://www.douyin.com' || !/^\/chat\/?$/.test(location.pathname)) {
    return { error: '当前页面不是抖音聊天页。' }
  }
  const all = selector => Array.from(document.querySelectorAll(selector)).filter(el => el.getClientRects().length)
  const prop = (el, field) => {
    const keys = Object.keys(el)
    const direct = el[keys.find(key => key.startsWith('__reactProps$'))]?.[field]
    if (direct) return direct
    let node = el[keys.find(key => key.startsWith('__reactFiber$'))]
    for (let depth = 0; node && depth < 30; depth++, node = node.return) {
      if (node.memoizedProps?.[field]) return node.memoizedProps[field]
    }
  }
  if (all('[data-e2e="login-container"]').length) return { error: '登录已失效，请重新登录。' }
  const active = '.conversationConversationItemcurConversation'
  const rows = all('[data-e2e="conversation-item"]').map(el => {
    const conv = prop(el, 'conversation')
    return {
      el, id: String(conv?.id || conv?.conversationId || ''),
      name: el.querySelector('.conversationConversationItemtitle')?.textContent?.replaceAll('\xa0', ' ').trim(),
      selected: el.matches(active) || !!el.querySelector(active)
    }
  })
  if (op === 'select') {
    const target = rows.filter(r => r.id === id)
    if (!target.length) {
      const list = document.querySelector('.conversationConversationListwrapper')
      if (list && list.scrollHeight - list.scrollTop > list.clientHeight + 1) {
        list.scrollTop += Math.max(100, list.clientHeight * 0.75)
        return { more: true }
      }
      return { error: '最近会话中没有这位好友，请在抖音重新打开该单聊。' }
    }
    if (target.length !== 1) return { error: '同一会话出现多次，请刷新重试。' }
    target[0].el.click()
    return { selected: true }
  }
  const selected = rows.filter(r => r.selected)
  const row = selected[0]
  if (selected.length !== 1 || !row.name || !/^0:1:\d+:\d+$/.test(row.id)) {
    return { error: '请先在聊天页点开一个可识别的好友单聊。' }
  }
  if (op === 'bind') return { id: row.id, name: row.name }
  if (row.id !== id) return { error: '会话已切换，操作停止。' }

  const editors = all('[data-e2e="msg-input"] [contenteditable="true"], .DraftEditor-root [contenteditable="true"]')
  if (editors.length !== 1) return { error: '找不到唯一的聊天输入框。' }
  const editor = editors[0]
  const text = el => el.innerText.replaceAll('\xa0', ' ').trim()
  const nodes = all('[data-e2e="msg-item-content"]')
  const history = nodes.map(el => {
    const msg = prop(el, 'message')
    const mine = el.closest('.MessageBoxContentisFromMe')
    const ms = new Date(msg?.createdAt).getTime()
    const status = mine?.querySelector('.semi-spin,[data-icon="spin"],[class*="im-saas-message-spin"],[aria-label*="重试"],[title*="重试"],[class*="SendStatusretry"],[class*="sendFailed"]')
    return { el, mine, status, room: String(msg?.conversationId), key: String(msg?.serverId || ''),
      date: Number.isFinite(ms) ? new Date(ms + 28800000).toISOString().slice(0,10) : '' }
  })
  if (!history.length || history.some(m => m.room !== id)) return { error: '无法核对聊天记录与当前会话。' }
  if (op === 'receipt') {
    const last = history.at(-1)
    return { ok: !!(last.mine && last.key && last.key !== before && !last.status &&
      last.date === day && text(last.el) === message && !text(editor)) }
  }
  if (skip && history.some(m => !m.date || m.status)) return { error: '已有消息的时间或发送状态不明确。' }
  if (skip && history.some(m => m.mine && m.date === day)) return { skip: true }
  if (skip && !history.some(m => m.date && m.date < day)) {
    return { error: '未加载到昨天或更早的记录，无法判断今天是否发过。' }
  }
  const buttons = all('[data-e2e="msg-send"], .messageMsgInputpublishBtn')
  if (op === 'send') {
    if (new Date(Date.now() + 28800000).toISOString().slice(0,10) !== day ||
        text(editor) !== message || buttons.length !== 1 || buttons[0].disabled ||
        buttons[0].getAttribute('aria-disabled') === 'true') {
      return { error: '时间、草稿或发送按钮异常，已停止。' }
    }
    const previous = history.at(-1).key
    buttons[0].click()
    return { before: previous }
  }
  if (text(editor) || editor.querySelector('img,video,[contenteditable="false"]')) {
    return { error: '输入框有草稿，请处理后再试。' }
  }
  if (op === 'focus') editor.focus()
  return { ready: true }
}

async function read(page, args) {
  const result = await page.evaluate(inspect, args)
  if (result.error) throw new Notice(result.error)
  return result
}

export class Douyin {
  constructor(context) { this.context = context }
  async open() {
    if (!this.tab || this.tab.isClosed()) {
      this.tab = await this.context.newPage()
      await this.tab.goto(CHAT, {waitUntil:'domcontentloaded'})
    } else if (!this.tab.url().startsWith(CHAT)) {
      await this.tab.goto(CHAT, {waitUntil:'domcontentloaded'})
    }
    await this.tab.bringToFront()
  }
  async current() {
    requireThat(this.tab && !this.tab.isClosed(), '请先打开抖音聊天并选中好友。')
    return read(this.tab, {op:'bind'})
  }
  async process(job, day, check, reserve) {
    const page = await this.context.newPage()
    const args = { id: job.id, day, skip: job.skip }
    try {
      await page.goto(CHAT, { waitUntil: 'domcontentloaded', timeout: 25000 })
      await page.locator('[data-e2e="conversation-item"]').first().waitFor({timeout: 15000})
        .catch(() => { throw new Notice('未加载会话列表，请检查登录或网页版本。') })
      await page.waitForTimeout(850)
      let found = false
      for (let i = 0; i < 32; i++) {
        const result = await read(page, { ...args, op: 'select' })
        if (result.selected) { found = true; break }
        await page.waitForTimeout(350)
      }
      requireThat(found, '未找到好友，请先打开该单聊使其回到最近列表。')
      await page.waitForTimeout(1200)
      const probe = await read(page, { ...args, op: 'probe' })
      if (probe.skip) return 'skip'
      if (check) return 'ready'
      reserve()
      const focused = await read(page, { ...args, op: 'focus' })
      if (focused.skip) return 'skip'
      await page.keyboard.insertText(job.message)
      await page.waitForTimeout(450)
      const sent = await read(page, { ...args, op: 'send', message: job.message })
      requireThat(!sent.skip, '检测到其他新消息，已停止，请检查草稿。')
      for (let i = 0; i < 12; i++) {
        await page.waitForTimeout(650)
        const receipt = await read(page, { ...args, op: 'receipt', message: job.message, before: sent.before })
        if (receipt.ok) return 'sent'
      }
      throw new Notice('发送结果不明确，请打开抖音核对。')
    } finally { await page.close().catch(() => {}) }
  }
}
