// Claude integration.
//  * Runs the user's local `claude` CLI (Claude Code), which is signed in with
//    their Claude subscription, in streaming JSON mode.
//  * Exposes the browser to Claude through a local MCP server (HTTP, random
//    port, secret token) so Claude can read pages and control tabs.
const http = require('http')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn, execFileSync } = require('child_process')

// ------------------------------------------------------------------ claude CLI
let claudePath = null
function findClaude() {
  if (claudePath && fs.existsSync(claudePath)) return claudePath
  const home = os.homedir()
  const candidates = [
    path.join(home, '.local/bin/claude'),
    path.join(home, '.claude/local/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(home, '.npm-global/bin/claude'),
  ]
  for (const c of candidates) if (fs.existsSync(c)) return (claudePath = c)
  try {
    const p = execFileSync('/bin/zsh', ['-lc', 'command -v claude'], { encoding: 'utf8', timeout: 5000 }).trim()
    if (p && fs.existsSync(p)) return (claudePath = p)
  } catch {}
  return null
}

function cliEnv() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_SSE_PORT
  const extra = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
  env.PATH = [...new Set([...(env.PATH || '').split(':').filter(Boolean), ...extra])].join(':')
  return env
}

// ------------------------------------------------------------------ tools
const READ_TOOLS = ['list_tabs', 'get_page_content', 'get_selection', 'screenshot', 'search_bookmarks', 'search_history']

const TOOLS = [
  { name: 'list_tabs', description: 'List all open tabs in the browser window (id, title, url, which is active).', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_page_content', description: 'Read the current (or given) tab: title, URL, visible text, and a numbered list of interactive elements. Use the element numbers with click / type_text. Call again after the page changes, since numbers are reassigned.', inputSchema: { type: 'object', properties: { tab_id: { type: 'number', description: 'Tab id (defaults to active tab)' }, max_chars: { type: 'number', description: 'Max characters of page text (default 12000)' } } } },
  { name: 'get_selection', description: 'Get the text the user currently has selected in the active tab.', inputSchema: { type: 'object', properties: {} } },
  { name: 'screenshot', description: 'Take a screenshot of the visible part of the active (or given) tab.', inputSchema: { type: 'object', properties: { tab_id: { type: 'number' } } } },
  { name: 'search_bookmarks', description: "Search the user's bookmarks by title or URL.", inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'search_history', description: "Search the user's browsing history.", inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] } },
  { name: 'navigate', description: 'Load a URL (or a Google search for plain words) in the active or given tab and wait for it to load.', inputSchema: { type: 'object', properties: { url: { type: 'string' }, tab_id: { type: 'number' } }, required: ['url'] } },
  { name: 'open_tab', description: 'Open a URL in a new tab and switch to it.', inputSchema: { type: 'object', properties: { url: { type: 'string' }, background: { type: 'boolean' } }, required: ['url'] } },
  { name: 'switch_tab', description: 'Make the given tab active.', inputSchema: { type: 'object', properties: { tab_id: { type: 'number' } }, required: ['tab_id'] } },
  { name: 'close_tab', description: 'Close a tab.', inputSchema: { type: 'object', properties: { tab_id: { type: 'number' } }, required: ['tab_id'] } },
  { name: 'go_back', description: 'Go back in the active tab history.', inputSchema: { type: 'object', properties: {} } },
  { name: 'go_forward', description: 'Go forward in the active tab history.', inputSchema: { type: 'object', properties: {} } },
  { name: 'reload', description: 'Reload the active tab.', inputSchema: { type: 'object', properties: {} } },
  { name: 'click', description: 'Click an element in the active tab, by element number from get_page_content, or by its visible text.', inputSchema: { type: 'object', properties: { element: { type: 'number' }, text: { type: 'string', description: 'Visible text/label of the element, used if element number is not given' } } } },
  { name: 'type_text', description: 'Type text into an input/textarea/editable element (by element number). Optionally clear it first and press Enter afterwards.', inputSchema: { type: 'object', properties: { element: { type: 'number' }, text: { type: 'string' }, clear: { type: 'boolean' }, submit: { type: 'boolean' } }, required: ['text'] } },
  { name: 'press_key', description: 'Press a key in the active tab, e.g. Enter, Tab, Escape, Backspace, ArrowDown, PageDown, or with modifiers like "Cmd+A".', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
  { name: 'scroll', description: 'Scroll the active tab.', inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] }, amount: { type: 'number', description: 'Pixels (default: one screen)' } }, required: ['direction'] } },
  { name: 'run_javascript', description: 'Run JavaScript in the active tab and return the JSON-serialisable result. Use for reading or manipulating the page when other tools are not enough.', inputSchema: { type: 'object', properties: { code: { type: 'string', description: 'An expression or IIFE; promises are awaited.' } }, required: ['code'] } },
  { name: 'wait', description: 'Wait for the active tab to finish loading, or for a number of milliseconds (max 10000).', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } } },
]

const INDEX_SCRIPT = `(() => {
  const MAX = 350
  document.querySelectorAll('[data-ember-id]').forEach(e => e.removeAttribute('data-ember-id'))
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]'
  const out = []
  let i = 0
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) continue
    const st = getComputedStyle(el)
    if (st.visibility === 'hidden' || st.display === 'none' || +st.opacity === 0) continue
    const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
    i++
    el.setAttribute('data-ember-id', i)
    const tag = el.tagName.toLowerCase()
    let label = (el.getAttribute('aria-label') || (tag === 'input' || tag === 'textarea' ? '' : el.innerText) || el.getAttribute('placeholder') || el.title || el.getAttribute('alt') || el.name || '').trim().replace(/\\s+/g, ' ').slice(0, 80)
    const val = (tag === 'input' || tag === 'textarea') && el.type !== 'password' && el.value ? ' value="' + String(el.value).slice(0, 60) + '"' : ''
    const kind = el.getAttribute('role') || (tag === 'input' ? 'input[' + (el.type || 'text') + ']' : tag)
    const href = tag === 'a' && el.href && !el.href.startsWith('javascript') ? ' -> ' + el.href.slice(0, 120) : ''
    out.push('[' + i + '] ' + kind + (label ? ' "' + label.replace(/"/g, "'") + '"' : '') + val + href + (inView ? '' : ' (offscreen)'))
    if (i >= MAX) break
  }
  return out
})()`

const FLASH = (sel) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  const r = el.getBoundingClientRect()
  const d = document.createElement('div')
  d.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #fb542b;border-radius:6px;box-shadow:0 0 0 4px rgba(251,84,43,.25);transition:opacity .5s;left:' + (r.left - 3) + 'px;top:' + (r.top - 3) + 'px;width:' + (r.width + 6) + 'px;height:' + (r.height + 6) + 'px'
  document.documentElement.appendChild(d)
  setTimeout(() => { d.style.opacity = 0; setTimeout(() => d.remove(), 600) }, 700)
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, tag: el.tagName.toLowerCase(), label: (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '').trim().slice(0, 60) }
})()`

const KEYMAP = { enter: 'Return', return: 'Return', tab: 'Tab', escape: 'Escape', esc: 'Escape', backspace: 'Backspace', delete: 'Delete', arrowdown: 'Down', arrowup: 'Up', arrowleft: 'Left', arrowright: 'Right', down: 'Down', up: 'Up', left: 'Left', right: 'Right', pagedown: 'PageDown', pageup: 'PageUp', home: 'Home', end: 'End', space: 'Space', ' ': 'Space' }
const MODMAP = { cmd: 'meta', command: 'meta', meta: 'meta', ctrl: 'control', control: 'control', alt: 'alt', option: 'alt', shift: 'shift' }

const sleep = ms => new Promise(r => setTimeout(r, ms))

function waitForLoad(wc, timeout = 15000) {
  return new Promise(resolve => {
    if (wc.isDestroyed() || !wc.isLoading()) return resolve()
    const t = setTimeout(done, timeout)
    function done() { clearTimeout(t); if (!wc.isDestroyed()) wc.removeListener('did-stop-loading', done); resolve() }
    wc.once('did-stop-loading', done)
  })
}

// ------------------------------------------------------------------ controller
class AIController {
  constructor({ getWindow, workDir }) {
    this.getWindow = getWindow
    this.workDir = workDir
    fs.mkdirSync(workDir, { recursive: true })
    this.token = crypto.randomBytes(24).toString('hex')
    this.port = null
    this.runs = new Map() // winId -> { proc }
    this.sessions = new Map() // winId -> claude session id
    this.pendingConfirms = new Map()
  }

  async start() {
    this.server = http.createServer((req, res) => this.handleHttp(req, res))
    await new Promise(r => this.server.listen(0, '127.0.0.1', r))
    this.port = this.server.address().port
  }

  status() {
    const p = findClaude()
    return { found: !!p, path: p }
  }

  // ---------------- MCP (streamable HTTP, JSON responses) ----------------
  handleHttp(req, res) {
    const m = req.url.match(/^\/mcp\/([a-f0-9]+)\/(\d+)\/(chat|agent)$/)
    if (!m || m[1] !== this.token) { res.writeHead(404); return res.end() }
    const winId = Number(m[2])
    const mode = m[3]
    if (req.method === 'GET') { res.writeHead(405); return res.end() }
    if (req.method === 'DELETE') { res.writeHead(200); return res.end() }
    if (req.method !== 'POST') { res.writeHead(405); return res.end() }
    let body = ''
    req.on('data', c => { body += c; if (body.length > 5e6) req.destroy() })
    req.on('end', async () => {
      let msg
      try { msg = JSON.parse(body) } catch { res.writeHead(400); return res.end() }
      const batch = Array.isArray(msg) ? msg : [msg]
      const replies = []
      for (const m of batch) {
        const r = await this.handleRpc(m, winId, mode)
        if (r) replies.push(r)
      }
      if (!replies.length) { res.writeHead(202); return res.end() }
      const out = Array.isArray(msg) ? replies : replies[0]
      res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'ember' })
      res.end(JSON.stringify(out))
    })
  }

  async handleRpc(m, winId, mode) {
    if (m.id === undefined || m.id === null) return null // notification
    const ok = result => ({ jsonrpc: '2.0', id: m.id, result })
    try {
      switch (m.method) {
        case 'initialize':
          return ok({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ember-browser', version: '1.0.0' } })
        case 'ping': return ok({})
        case 'tools/list':
          return ok({ tools: mode === 'agent' ? TOOLS : TOOLS.filter(t => READ_TOOLS.includes(t.name)) })
        case 'tools/call': {
          const name = m.params?.name
          if (mode !== 'agent' && !READ_TOOLS.includes(name)) return ok({ content: [{ type: 'text', text: 'This tool is only available in Agent mode. Ask the user to switch the assistant to Agent mode.' }], isError: true })
          const content = await this.callTool(winId, name, m.params?.arguments || {})
          return ok({ content })
        }
        default:
          return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }
      }
    } catch (e) {
      return ok({ content: [{ type: 'text', text: 'Error: ' + (e.message || String(e)) }], isError: true })
    }
  }

  async confirm(win, text) {
    if (win.store.settings.aiPermission !== 'ask') return true
    const id = crypto.randomBytes(6).toString('hex')
    win.sendUI('ai:event', { type: 'confirm', id, text })
    return new Promise(resolve => {
      const t = setTimeout(() => { this.pendingConfirms.delete(id); resolve(false) }, 120000)
      this.pendingConfirms.set(id, v => { clearTimeout(t); resolve(v) })
    })
  }

  answerConfirm(id, allow) {
    const fn = this.pendingConfirms.get(id)
    if (fn) { this.pendingConfirms.delete(id); fn(!!allow) }
  }

  tabFor(win, tabId) {
    const t = tabId != null ? win.tabs.find(t => t.id === tabId) : win.activeTab
    if (!t) throw new Error(tabId != null ? `No tab with id ${tabId}` : 'No active tab')
    return t
  }

  async callTool(winId, name, a) {
    const win = this.getWindow(winId)
    if (!win) throw new Error('Browser window is closed')
    const text = s => [{ type: 'text', text: s }]
    const activity = (label) => win.sendUI('ai:event', { type: 'activity', label })
    const pageLine = (t) => `Page now: "${t.wc.getTitle()}" — ${t.wc.getURL()}`
    const MUTATING = !READ_TOOLS.includes(name)
    if (MUTATING) {
      const desc = describeAction(name, a)
      if (!(await this.confirm(win, desc))) return text('The user declined this action.')
    }

    switch (name) {
      case 'list_tabs': {
        activity('Looking at your tabs')
        return text(win.tabs.map(t => `${t.id === win.activeTab?.id ? '* ' : '  '}[${t.id}] ${t.wc.getTitle() || 'Untitled'} — ${t.wc.getURL()}`).join('\n') || 'No tabs')
      }
      case 'get_page_content': {
        const t = this.tabFor(win, a.tab_id)
        activity(`Reading “${trim(t.wc.getTitle(), 40)}”`)
        await waitForLoad(t.wc, 8000)
        const max = Math.min(a.max_chars || 12000, 60000)
        const [pageText, elements] = await Promise.all([
          t.wc.executeJavaScript(`(document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n')`, true).catch(() => ''),
          t.wc.executeJavaScript(INDEX_SCRIPT, true).catch(() => []),
        ])
        return text(`Title: ${t.wc.getTitle()}\nURL: ${t.wc.getURL()}\n\n--- Page text ---\n${String(pageText).slice(0, max)}${pageText.length > max ? '\n…(truncated)' : ''}\n\n--- Interactive elements ---\n${elements.join('\n') || '(none found)'}`)
      }
      case 'get_selection': {
        const t = this.tabFor(win)
        const s = await t.wc.executeJavaScript('String(getSelection())', true).catch(() => '')
        return text(s || '(nothing selected)')
      }
      case 'screenshot': {
        const t = this.tabFor(win, a.tab_id)
        activity('Taking a screenshot')
        let img = await t.wc.capturePage()
        const { width } = img.getSize()
        if (width > 1280) img = img.resize({ width: 1280 })
        return [{ type: 'image', data: img.toJPEG(72).toString('base64'), mimeType: 'image/jpeg' }]
      }
      case 'search_bookmarks': {
        const r = win.store.searchBookmarks(a.query || '', 20)
        return text(r.map(b => `${b.title} — ${b.url}`).join('\n') || 'No matching bookmarks')
      }
      case 'search_history': {
        const r = win.store.searchHistory(a.query || '', Math.min(a.limit || 20, 100))
        return text(r.map(h => `${new Date(h.time).toLocaleString()}  ${h.title} — ${h.url}`).join('\n') || 'No matching history')
      }
      case 'navigate': {
        const t = this.tabFor(win, a.tab_id)
        activity(`Going to ${trim(a.url, 50)}`)
        t.wc.loadURL(win.normalizeInput(a.url)).catch(() => {})
        await sleep(300); await waitForLoad(t.wc)
        return text(pageLine(t))
      }
      case 'open_tab': {
        activity(`Opening ${trim(a.url, 50)}`)
        const t = win.createTab(win.normalizeInput(a.url), { active: !a.background })
        await sleep(300); await waitForLoad(t.wc)
        return text(`Opened tab [${t.id}]. ${pageLine(t)}`)
      }
      case 'switch_tab': {
        const t = this.tabFor(win, a.tab_id)
        win.selectTab(t.id)
        return text(`Switched to [${t.id}]. ${pageLine(t)}`)
      }
      case 'close_tab': {
        this.tabFor(win, a.tab_id)
        win.closeTab(a.tab_id)
        return text('Closed tab ' + a.tab_id)
      }
      case 'go_back': { const t = this.tabFor(win); t.wc.navigationHistory.goBack(); await sleep(300); await waitForLoad(t.wc); return text(pageLine(t)) }
      case 'go_forward': { const t = this.tabFor(win); t.wc.navigationHistory.goForward(); await sleep(300); await waitForLoad(t.wc); return text(pageLine(t)) }
      case 'reload': { const t = this.tabFor(win); t.wc.reload(); await sleep(300); await waitForLoad(t.wc); return text(pageLine(t)) }
      case 'click': {
        const t = this.tabFor(win)
        let selector
        if (a.element != null) selector = `[data-ember-id="${Number(a.element)}"]`
        else if (a.text) {
          await t.wc.executeJavaScript(INDEX_SCRIPT, true)
          const found = await t.wc.executeJavaScript(`(() => { const q = ${JSON.stringify(String(a.text).toLowerCase().trim())}; const lab = el => (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '').toLowerCase().trim(); const els = [...document.querySelectorAll('[data-ember-id]')]; const hit = els.find(el => lab(el) === q) || els.find(el => lab(el).includes(q)); return hit ? hit.dataset.emberId : null })()`, true)
          if (!found) return text(`No clickable element with text "${a.text}". Call get_page_content to see elements.`)
          selector = `[data-ember-id="${found}"]`
        } else return text('Provide element or text.')
        const info = await t.wc.executeJavaScript(FLASH(selector), true)
        if (!info) return text('Element not found — the page may have changed. Call get_page_content again.')
        activity(`Clicking “${trim(info.label || info.tag, 40)}”`)
        await sleep(120)
        const z = t.wc.getZoomFactor()
        const x = Math.round(info.x * z), y = Math.round(info.y * z)
        t.wc.sendInputEvent({ type: 'mouseMove', x, y })
        t.wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
        t.wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
        await sleep(700); await waitForLoad(t.wc, 10000)
        return text(`Clicked ${info.tag} "${info.label}". ${pageLine(t)}`)
      }
      case 'type_text': {
        const t = this.tabFor(win)
        if (a.element != null) {
          const sel = `[data-ember-id="${Number(a.element)}"]`
          const info = await t.wc.executeJavaScript(FLASH(sel), true)
          if (!info) return text('Element not found — call get_page_content again.')
          const z = t.wc.getZoomFactor()
          const x = Math.round(info.x * z), y = Math.round(info.y * z)
          t.wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
          t.wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
          await sleep(100)
          await t.wc.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el && document.activeElement !== el) el.focus() })()`, true)
        }
        activity(`Typing “${trim(a.text, 40)}”`)
        if (a.clear) {
          await t.wc.executeJavaScript(`(() => { const el = document.activeElement; if (el && 'select' in el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) el.select(); else document.execCommand('selectAll') })()`, true)
          t.wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' }); t.wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' })
        }
        await t.wc.insertText(String(a.text))
        if (a.submit) {
          await sleep(80)
          t.wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
          t.wc.sendInputEvent({ type: 'char', keyCode: '\r' })
          t.wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
          await sleep(700); await waitForLoad(t.wc, 10000)
        }
        return text(`Typed text${a.submit ? ' and pressed Enter' : ''}. ${pageLine(t)}`)
      }
      case 'press_key': {
        const t = this.tabFor(win)
        const parts = String(a.key).split('+').map(s => s.trim())
        const keyName = parts.pop()
        const modifiers = parts.map(p => MODMAP[p.toLowerCase()]).filter(Boolean)
        const keyCode = KEYMAP[keyName.toLowerCase()] || keyName
        activity(`Pressing ${a.key}`)
        t.wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
        if (keyCode === 'Return') t.wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers })
        else if (keyCode.length === 1 && !modifiers.some(m => m === 'meta' || m === 'control')) t.wc.sendInputEvent({ type: 'char', keyCode, modifiers })
        t.wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
        await sleep(400); await waitForLoad(t.wc, 8000)
        return text(`Pressed ${a.key}. ${pageLine(t)}`)
      }
      case 'scroll': {
        const t = this.tabFor(win)
        activity(`Scrolling ${a.direction}`)
        const amt = a.amount ? Number(a.amount) : null
        const js = { up: `scrollBy(0, -(${amt} || innerHeight * 0.85))`, down: `scrollBy(0, ${amt} || innerHeight * 0.85)`, top: 'scrollTo(0, 0)', bottom: 'scrollTo(0, document.documentElement.scrollHeight)' }[a.direction] || 'void 0'
        const pos = await t.wc.executeJavaScript(`(async () => { ${js}; await new Promise(r => setTimeout(r, 250)); return { y: Math.round(scrollY), h: document.documentElement.scrollHeight, vh: innerHeight } })()`, true).catch(() => null)
        return text(pos ? `Scrolled. Position ${pos.y}px of ${pos.h}px (viewport ${pos.vh}px).` : 'Scrolled.')
      }
      case 'run_javascript': {
        const t = this.tabFor(win)
        activity('Running a script on the page')
        const r = await t.wc.executeJavaScript(`(async () => { const __r = await (${a.code}); try { return JSON.stringify(__r, null, 1) } catch { return String(__r) } })()`, true)
          .catch(async () => t.wc.executeJavaScript(`(async () => { const __r = await (async () => { ${a.code} })(); try { return JSON.stringify(__r, null, 1) } catch { return String(__r) } })()`, true))
        return text(String(r ?? 'undefined').slice(0, 30000))
      }
      case 'wait': {
        const t = this.tabFor(win)
        if (a.ms) await sleep(Math.min(Number(a.ms), 10000))
        else await waitForLoad(t.wc)
        return text(`Done waiting. ${pageLine(t)}`)
      }
    }
    throw new Error('Unknown tool ' + name)
  }

  // ---------------- conversations ----------------
  reset(winId) { this.stop(winId); this.sessions.delete(winId) }

  stop(winId) {
    const run = this.runs.get(winId)
    if (run) { try { run.proc.kill('SIGTERM') } catch {} this.runs.delete(winId) }
  }

  async buildContext(win, includePage) {
    const t = win.activeTab
    const lines = []
    if (t && !t.wc.isDestroyed()) {
      const url = t.wc.getURL()
      lines.push(`Active tab [${t.id}]: "${t.wc.getTitle()}" — ${url}`)
      if (/^https?:|^file:/.test(url)) {
        const sel = await t.wc.executeJavaScript('String(getSelection()).slice(0, 4000)', true).catch(() => '')
        if (sel) lines.push(`User's selected text:\n"""${sel}"""`)
        if (includePage) {
          const txt = await t.wc.executeJavaScript(`(document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 14000)`, true).catch(() => '')
          if (txt) lines.push(`Visible page text (may be truncated):\n"""${txt}"""`)
        }
      }
    }
    const others = win.tabs.filter(x => x !== t).slice(0, 25)
    if (others.length) lines.push('Other open tabs:\n' + others.map(x => `  [${x.id}] ${trim(x.wc.getTitle(), 60)} — ${trim(x.wc.getURL(), 100)}`).join('\n'))
    return lines.join('\n\n')
  }

  async ask(win, { prompt, mode = 'chat', includePage = true }) {
    const winId = win.id
    this.stop(winId)
    const bin = findClaude()
    if (!bin) {
      win.sendUI('ai:event', { type: 'error', message: 'Claude Code isn’t installed. Install it from claude.com/code, run `claude` once in Terminal to sign in with your Claude subscription, then try again.' })
      return
    }
    const context = await this.buildContext(win, includePage)
    const fullPrompt = `<browser_context>\n${context}\n</browser_context>\n\n${prompt}`
    const mcpConfig = JSON.stringify({ mcpServers: { ember: { type: 'http', url: `http://127.0.0.1:${this.port}/mcp/${this.token}/${winId}/${mode}` } } })
    const allowed = mode === 'agent' ? ['mcp__ember', 'WebSearch', 'WebFetch'] : [...READ_TOOLS.map(n => 'mcp__ember__' + n), 'WebSearch', 'WebFetch']
    const args = [
      '-p',
      '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--setting-sources', 'project',
      '--strict-mcp-config', '--mcp-config', mcpConfig,
      '--tools', 'WebSearch', 'WebFetch',
      '--allowedTools', ...allowed,
      '--append-system-prompt', systemPrompt(mode),
    ]
    const model = win.store.settings.aiModel
    if (model && model !== 'default') args.push('--model', model)
    const sid = this.sessions.get(winId)
    if (sid) args.push('--resume', sid)

    const proc = spawn(bin, args, { cwd: this.workDir, env: cliEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
    this.runs.set(winId, { proc })
    proc.stdin.end(fullPrompt)
    win.sendUI('ai:event', { type: 'start' })

    let buf = ''
    let stderr = ''
    let gotResult = false
    let sawText = false
    proc.stdout.on('data', chunk => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        let ev
        try { ev = JSON.parse(line) } catch { continue }
        if (ev.type === 'system' && ev.subtype === 'init' && ev.session_id) this.sessions.set(winId, ev.session_id)
        else if (ev.type === 'stream_event') {
          const e = ev.event
          if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') { sawText = true; win.sendUI('ai:event', { type: 'text', text: e.delta.text }) }
          else if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
            const n = e.content_block.name || ''
            if (!n.startsWith('mcp__ember__')) win.sendUI('ai:event', { type: 'activity', label: n === 'WebSearch' ? 'Searching the web' : n === 'WebFetch' ? 'Reading a web page' : 'Using ' + n })
          } else if (e?.type === 'message_start') win.sendUI('ai:event', { type: 'turn' })
        } else if (ev.type === 'result') {
          gotResult = true
          if (ev.session_id) this.sessions.set(winId, ev.session_id)
          if (ev.is_error) win.sendUI('ai:event', { type: 'error', message: friendlyError(ev.result || ev.error || stderr) })
          else if (!sawText && ev.result) win.sendUI('ai:event', { type: 'text', text: ev.result })
        }
      }
    })
    proc.stderr.on('data', d => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-20000) })
    proc.on('close', code => {
      if (this.runs.get(winId)?.proc === proc) this.runs.delete(winId)
      if (!gotResult && code !== 0 && code !== null) {
        if (/session|resume/i.test(stderr)) this.sessions.delete(winId)
        win.sendUI('ai:event', { type: 'error', message: friendlyError(stderr || `Claude exited with code ${code}`) })
      }
      win.sendUI('ai:event', { type: 'done' })
    })
    proc.on('error', err => win.sendUI('ai:event', { type: 'error', message: err.message }))
  }

  // One-shot completion (used for omnibox "ask" and quick actions without UI streaming).
  quick(prompt, { model } = {}) {
    return new Promise((resolve, reject) => {
      const bin = findClaude()
      if (!bin) return reject(new Error('Claude Code not installed'))
      const args = ['-p', '--output-format', 'json', '--setting-sources', 'project', '--strict-mcp-config', '--tools', '', '--no-session-persistence']
      if (model && model !== 'default') args.push('--model', model)
      const proc = spawn(bin, args, { cwd: this.workDir, env: cliEnv() })
      let out = '', err = ''
      proc.stdout.on('data', d => out += d)
      proc.stderr.on('data', d => err += d)
      proc.on('close', () => {
        try { const j = JSON.parse(out); j.is_error ? reject(new Error(friendlyError(j.result))) : resolve(j.result) }
        catch { reject(new Error(friendlyError(err || out))) }
      })
      proc.stdin.end(prompt)
    })
  }
}

function trim(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s }

function describeAction(name, a) {
  switch (name) {
    case 'navigate': return `Go to ${a.url}`
    case 'open_tab': return `Open a new tab: ${a.url}`
    case 'switch_tab': return `Switch to tab ${a.tab_id}`
    case 'close_tab': return `Close tab ${a.tab_id}`
    case 'click': return a.element != null ? `Click element #${a.element}` : `Click “${a.text}”`
    case 'type_text': return `Type “${trim(a.text, 80)}”${a.submit ? ' and press Enter' : ''}`
    case 'press_key': return `Press ${a.key}`
    case 'run_javascript': return `Run a script on the page:\n${trim(a.code, 300)}`
    case 'scroll': return `Scroll ${a.direction}`
    default: return name.replace(/_/g, ' ')
  }
}

function friendlyError(s) {
  s = String(s || '').trim()
  if (/not logged in|login|authenticate|unauthorized|invalid api key|401/i.test(s)) return 'Claude Code isn’t signed in. Open Terminal, run `claude`, and sign in with your Claude account (Pro/Max), then try again.'
  if (/usage limit|rate limit|429/i.test(s)) return 'You’ve hit your Claude usage limit for now. ' + s.slice(0, 200)
  return s.slice(0, 600) || 'Something went wrong talking to Claude.'
}

function systemPrompt(mode) {
  return `You are Claude, the AI assistant built into Ember, the user's web browser. You appear in a side panel next to the page they're viewing.
Each message includes a <browser_context> block describing the active tab (and often its text and the user's selection) — use it to answer questions about "this page", "this article", "this email", etc.
You have browser tools (mcp__ember__*).${mode === 'agent'
    ? ` AGENT MODE IS ON: you can fully operate the browser — open/switch/close tabs, navigate, click, type, press keys, scroll, run JavaScript, take screenshots. To act on a page: call get_page_content to get numbered elements, then click / type_text by number; re-read the page after it changes. Work step by step until the task is done, then summarize what you did in a sentence or two.
Safety: never submit payments or purchases, send emails/messages, delete data, or change account security settings unless the user explicitly asked for that exact action in this conversation. Never type passwords the user hasn't given you. If a step needs the user (login, 2FA, CAPTCHA), stop and tell them.`
    : ` You're in CHAT mode: you can read tabs, the selection, bookmarks, history, and take screenshots, but not click or type. If the user asks you to do something on a page, tell them to switch on Agent mode (the toggle at the top of this panel).`}
You can also search the web (WebSearch/WebFetch) when the page isn't enough.
Style: concise, friendly, well-formatted Markdown (short paragraphs, bullet lists, tables when helpful). Link sources with Markdown links. Don't restate the browser context back to the user.`
}

module.exports = { AIController, findClaude }
