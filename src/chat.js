import { LoginRequired, NetworkUnavailable, Notice, requireThat } from './domain.js'

export const CHAT = 'https://www.douyin.com/chat'

// Runs inside the chat tab. Only identity, eligibility and result flags leave the page.
function inspect({ op, id, ids, message, skip, day, before, clickRow, owner, observed }) {
  if (location.origin !== 'https://www.douyin.com' || !/^\/chat\/?$/.test(location.pathname)) {
    return { error: '当前页面不是抖音聊天页。' }
  }
  const all = selector => Array.from(document.querySelectorAll(selector)).filter(el => el.getClientRects().length)
  const prop = (el, field) => {
    const keys = Object.keys(el)
    const usable = value => field === 'conversation' ? value?.id || value?.conversationId :
      value?.conversationId && value.createdAt != null
    const direct = el[keys.find(key => key.startsWith('__reactProps$'))]?.[field]
    if (usable(direct)) return direct
    let node = el[keys.find(key => key.startsWith('__reactFiber$'))]
    for (let depth = 0; node && depth < 30; depth++, node = node.return) {
      const value = node.memoizedProps?.[field]
      if (usable(value)) return value
    }
  }
  if (all('[data-e2e="login-container"],[data-e2e="login-modal"]').length) return { login:true, error: '登录已失效，请重新登录。' }
  const active = '.conversationConversationItemcurConversation'
  const rows = all('[data-e2e="conversation-item"]').map(el => {
    const conv = prop(el, 'conversation')
    return {
      el, id: String(conv?.id || conv?.conversationId || ''),
      name: el.querySelector('.conversationConversationItemtitle')?.textContent?.replaceAll('\xa0', ' ').trim(),
      selected: el.matches(active) || !!el.querySelector(active)
    }
  })
  if (op==='identity' || op==='contacts' || owner) {
    // Direct thread identifiers encode two participants. Direction, ordering,
    // repeated DOM rows and display names are not evidence of who is signed in.
    const pairs=rows.filter(r=>/^0:1:\d+:\d+$/.test(r.id)).map(r=>r.id.split(':').slice(2))
    const common=pairs.length>=2 ? pairs[0].filter(x=>pairs.every(pair=>pair.includes(x))) : []
    const unique=common.length===1 && pairs.every(([a,b])=>a!==b && a!=='0' && b!=='0')
    if (!unique || (owner && common[0]!==owner)) return {identityError:true}
    if (op==='contacts') return {owner:common[0],contacts:rows.filter(r=>r.name && /^0:1:\d+:\d+$/.test(r.id)).map(r=>({id:r.id,name:r.name}))}
    if (op==='identity') return {owner:common[0],known:!ids.length || rows.some(r=>ids.includes(r.id))}
    if (id && !id.split(':').slice(2).includes(owner)) return {identityError:true}
  }
  if (op==='verify') return {known:rows.some(r=>ids.includes(r.id))}
  const selected = rows.filter(r => r.selected)
  const row = selected[0]
  if (op === 'locate') {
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
    if (selected.length === 1 && row.id === id) return { selected: true }
    const item = target[0].el
    const title = item.querySelector('.conversationConversationItemtitle')
    return !clickRow && title?.getClientRects().length ? title : item
  }
  if (op === 'selected') {
    return { matched: selected.length === 1 && row.id === id, count: selected.length }
  }
  if (op === 'bind') {
    if (selected.length !== 1 || !row.name || !/^0:1:\d+:\d+$/.test(row.id)) {
      return { error: '请先在聊天页点开一个可识别的好友单聊。' }
    }
    return { id: row.id, name: row.name }
  }
  if (selected.length !== 1) return { error: '无法确认唯一选中的会话，已停止。' }
  if (row.id !== id) return { error: '会话已切换，操作停止。' }

  const editors = all('[data-e2e="msg-input"] [contenteditable="true"], .DraftEditor-root [contenteditable="true"]')
  if (editors.length !== 1) return { waiting: true, error: '找不到唯一的聊天输入框。' }
  const editor = editors[0]
  // The web editor keeps U+200B caret markers even when it is empty.
  // Preserve internal joiners (e.g. emoji) and all actual draft content.
  const text = el => el.innerText.replaceAll('\xa0', ' ').replace(/^[\s\u200b]+|[\s\u200b]+$/g, '')
  const hasAttachment = () => editor.querySelector('img,video,audio,[contenteditable="false"]')
  const now = Date.now()
  function timestamp(value) {
    // Numeric strings must not go through Date.parse (which can infer a year).
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
    let ms
    if (Number.isSafeInteger(value)) ms = value < 1e11 ? value * 1000 : value
    else if (value instanceof Date || (typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))) {
      ms = new Date(value).getTime()
    }
    // Reject epoch placeholders, unknown units and excessive clock skew.
    return ms >= 946684800000 && ms <= now + 60000 ? ms : NaN
  }
  const nodes = all('[data-e2e="msg-item-content"]')
  const history = nodes.map(el => {
    const msg = prop(el, 'message')
    const mine = el.closest('.MessageBoxContentisFromMe')
    const ms = timestamp(msg?.createdAt)
    const status = mine?.querySelector('.semi-spin,[data-icon="spin"],[class*="im-saas-message-spin"],[aria-label*="重试"],[title*="重试"],[class*="SendStatusretry"],[class*="sendFailed"]')
    return { el, mine, status, ms, room: String(msg?.conversationId), key: String(msg?.serverId || ''),
      date: Number.isFinite(ms) ? new Date(ms + 28800000).toISOString().slice(0,10) : '' }
  })
  if (!history.length) return { waiting: true, error: '该单聊没有加载出聊天记录，请检查网页。' }
  if (history.some(m => m.room !== id)) return { waiting: true, error: '无法核对聊天记录与当前会话。' }
  if (op === 'receipt') {
    // Douyin can render newest first. Ignore reordering, delayed old history
    // and local echoes that have not yet received a server ID.
    const existing = new Set(before.keys)
    return { ok: !text(editor) && history.some(m => m.mine && !m.status &&
      m.key && m.key !== '0' && !existing.has(m.key) && m.date === day &&
      m.ms >= before.time - 5000 && text(m.el) === message) }
  }
  if (skip && history.some(m => !m.date || m.status)) return { error: '已有消息的时间或发送状态不明确。' }
  if (skip && history.some(m => m.mine && m.date === day)) return { skip: true }
  if (skip && !history.some(m => m.date && m.date < day)) {
    if (observed && op === 'probe') {
      for (const m of history) if (!observed.has(m.key)) observed.set(m.key, m.ms)
    }
    return { waiting: true, needsHistory: true, error: '未加载到昨天或更早的记录，无法判断今天是否发过。' }
  }
  // A virtual list can replace the newest messages with an older, disjoint
  // slice. That is never evidence that we haven't already sent something.
  if (observed?.size) {
    const current = new Map(history.map(m => [m.key, m.ms]))
    for (const [key, ms] of observed) {
      if (!key || key === '0' || current.get(key) !== ms)
        return { waiting: true, error: '聊天记录不连续，无法判断今天是否发过。' }
    }
  }
  const buttons = all('[data-e2e="msg-send"], .messageMsgInputpublishBtn')
  if (op === 'send') {
    if (new Date(Date.now() + 28800000).toISOString().slice(0,10) !== day ||
        hasAttachment() || text(editor) !== message || buttons.length !== 1 || buttons[0].disabled ||
        buttons[0].getAttribute('aria-disabled') === 'true') {
      return { error: '时间、草稿或发送按钮异常，已停止。' }
    }
    const previous = {keys: history.map(m => m.key), time: Date.now()}
    // The chat page can attach its click handler directly to an SVG icon.
    // Dispatch exactly once, in the same task as the recipient and draft checks.
    const button = buttons[0]
    if (button.closest(':disabled, [aria-disabled="true"], [inert]')) {
      return { error: '发送控件当前不可用，已停止。' }
    }
    if (typeof button.click === 'function') button.click()
    else if (button instanceof SVGElement) {
      button.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true, view:window}))
    } else return { error: '无法识别发送控件，已停止。' }
    return { before: previous }
  }
  if (text(editor) || hasAttachment()) {
    return { error: '输入框有草稿，请处理后再试。' }
  }
  if (op === 'focus') editor.focus()
  return { ready: true }
}

function identityError() {
  const error=new LoginRequired()
  error.message='账号不匹配或无法确认身份。请登录原账号，并在最近列表显示至少两位不同好友的单聊。'
  return error
}

async function read(page, args) {
  const result = await page.evaluate(inspect, args)
  if (result.identityError) throw identityError()
  if (result.login) throw new LoginRequired()
  if (result.error) throw new Notice(result.error)
  return result
}

// Virtualized lists can replace or reorder rows during a click. Resolve the
// conversation ID again for each attempt and never reuse a numeric row index.
async function selectChat(page, id, owner) {
  let attempts = 0
  let blocked = false
  let count = 0
  for (let step = 0; step < 36 && attempts < 3; step++) {
    const handle = await page.evaluateHandle(inspect, { op: 'locate', id, owner, clickRow: attempts === 2 })
    try {
      const element = handle.asElement()
      if (!element) {
        const state = await handle.jsonValue()
        if (state.identityError) throw identityError()
        if (state.login) throw new LoginRequired()
        if (state.selected) return
        if (state.error && step >= 3) throw new Notice(state.error)
        await page.waitForTimeout(350)
        continue
      }
      attempts++
      try {
        await element.click({ timeout: 2200 })
        blocked = false
      } catch {
        blocked = true
        await page.waitForTimeout(300)
        continue
      }
    } finally { await handle.dispose() }
    for (let poll = 0; poll < 12; poll++) {
      await page.waitForTimeout(200)
      const state = await read(page, { op: 'selected', id, owner })
      if (state.matched) return
      count = state.count
    }
  }
  if (!attempts) throw new Notice('未找到好友，请先打开该单聊使其回到最近列表。')
  if (blocked) throw new Notice('无法点击目标单聊，请检查抖音聊天页是否有弹窗遮挡。')
  throw new Notice('未能选中目标单聊（已尝试 ' + attempts + ' 次，选中行数 ' + count + '）。请检查聊天页是否可正常切换。')
}

async function waitForChat(page, args) {
  let lastError
  let partial = 0
  // Require two observations to avoid matching a partially rendered editor.
  let ready = false
  for (let i = 0; i < 25; i++) {
    await page.waitForTimeout(300)
    // Only fixed-viewport background pages can grow. Keep the newest messages
    // in view and retain their identifiers in the page through the final checks.
    const view = partial >= 2 && page.viewportSize()
    const grow = view && view.height < 2160
    if (grow) args.observed ??= await page.evaluateHandle(() => new Map())
    const result = await page.evaluate(inspect, { ...args, op:'probe' })
    if (result.identityError) throw identityError()
    if (result.login) throw new LoginRequired()
    if (result.error && !result.waiting) throw new Notice(result.error)
    if (result.skip || (result.ready && ready)) return result
    if (result.needsHistory && grow) {
      await page.setViewportSize({width:view.width, height:Math.min(2160, view.height + 720)})
      partial = 0
    } else partial = result.needsHistory ? partial + 1 : 0
    ready = result.ready
    lastError = result.error
  }
  throw new Notice(lastError || '聊天页仍在加载，请稍后重试。')
}

async function loadChat(page) {
  // Only retry connectivity problems before a conversation is opened.
  try {
    await page.goto(CHAT, { waitUntil: 'domcontentloaded', timeout: 25000 })
  } catch (error) {
    if (error.name === 'TimeoutError' ||
      /net::ERR_(?:INTERNET_DISCONNECTED|NETWORK_CHANGED|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|CONNECTION_(?:TIMED_OUT|REFUSED|RESET|CLOSED)|PROXY_CONNECTION_FAILED|TIMED_OUT)\b/.test(error.message)) {
      throw new NetworkUnavailable()
    }
    throw error
  }
  const conversation = page.locator('[data-e2e="conversation-item"]').first()
  const login = page.locator('[data-e2e="login-container"]:visible, [data-e2e="login-modal"]:visible, [data-e2e="login-button"]:visible')
    .or(page.getByText(/^(扫码登录|登录后查看消息|登录后查看私信|登录抖音)$/).filter({visible:true})).first()
  await conversation.or(login).first().waitFor({timeout: 15000})
    .catch(async () => {
      if (await page.evaluate(()=>!navigator.onLine).catch(()=>false)) throw new NetworkUnavailable()
      if (await login.isVisible() || /\/login(?:[/?#]|$)/.test(page.url())) throw new LoginRequired()
      throw new Notice('未加载会话列表，请检查登录或网页版本。')
    })
  if (await login.isVisible() && !await conversation.isVisible()) throw new LoginRequired()
}

export class Douyin {
  constructor(context,owner) { this.context = context; this.owner=owner }
  async open() {
    if (!this.tab || this.tab.isClosed()) {
      this.tab = await this.context.newPage()
      await this.tab.goto(CHAT, {waitUntil:'domcontentloaded'})
    } else if (!this.tab.url().startsWith(CHAT)) {
      await this.tab.goto(CHAT, {waitUntil:'domcontentloaded'})
    }
    await this.tab.bringToFront()
  }
  async contacts() {
    requireThat(this.tab && !this.tab.isClosed(),'请打开扫码窗口。')
    return read(this.tab,{op:'contacts',owner:this.owner})
  }
  async current() {
    requireThat(this.tab && !this.tab.isClosed(), '请先打开抖音聊天并选中好友。')
    return read(this.tab, {op:'bind',owner:this.owner})
  }
  async identity(ids=[]) {
    const page=await this.context.newPage()
    try {
      await loadChat(page)
      for(let i=0;i<10;i++) {
        const state=await page.evaluate(inspect,{op:'identity',ids,owner:this.owner})
        if (state.login) throw new LoginRequired()
        if (state.owner && state.known) return state.owner
        await page.waitForTimeout(250)
      }
      throw identityError()
    } finally {await page.close().catch(()=>{})}
  }
  async verifyLogin(ids) {
    if (this.owner || !ids.length) return this.identity(ids)
    const page=await this.context.newPage()
    try {
      await loadChat(page)
      // A different signed-in account must not release the hold.
      for (let i=0;i<10;i++) {
        if ((await read(page,{op:'verify',ids})).known) return
        await page.waitForTimeout(250)
      }
      throw new Notice('未找到原计划的单聊。请确认账号，并在聊天页打开一位计划好友后再验证。')
    } finally { await page.close().catch(()=>{}) }
  }
  async process(job, day, check, reserve) {
    const page = await this.context.newPage()
    const args = { id: job.id, day, skip: job.skip, owner:this.owner }
    try {
      await loadChat(page)
      await selectChat(page, job.id,this.owner)
      const probe = await waitForChat(page, args)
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
