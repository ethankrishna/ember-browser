// Automated smoke test. Run with EMBER_SELFTEST=<outdir> EMBER_USER_DATA=<tmpdir>.
const { app } = require('electron')
const fs = require('fs')
const path = require('path')
const http = require('http')
const { execFile } = require('child_process')

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function run(ctx) {
  const out = process.env.EMBER_SELFTEST
  fs.mkdirSync(out, { recursive: true })
  const results = []
  const ok = (name, pass, info = '') => { results.push({ name, pass: !!pass, info: String(info).slice(0, 400) }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${info ? '— ' + String(info).slice(0, 200) : ''}`) }
  const skipAI = process.env.EMBER_SKIP_AI === '1'
  try {
    // ---- accounts
    const acct = ctx.accounts.create({ name: 'Test User', username: 'tester', password: 'secret123' })
    ok('account create', !!acct.id)
    ok('password verify (good)', ctx.accounts.verify(acct.id, 'secret123'))
    ok('password verify (bad)', !ctx.accounts.verify(acct.id, 'nope'))

    await ctx.startSession(acct)
    await sleep(2500)
    const w = ctx.focused()
    ok('window opened', !!w && w.tabs.length === 1, w && w.tabs.map(t => t.wc.getURL()).join(','))

    // capture UI events
    const events = []
    const origSend = w.sendUI.bind(w)
    w.sendUI = (ch, p) => { if (ch === 'ai:event') events.push(p); return origSend(ch, p) }

    const shot = async (name) => {
      try {
        const id = w.win.getMediaSourceId().split(':')[1]
        await new Promise(r => execFile('/usr/sbin/screencapture', ['-x', '-o', '-l', id, path.join(out, name + '.png')], () => r()))
      } catch {}
      try { fs.writeFileSync(path.join(out, name + '-ui.png'), (await w.ui.webContents.capturePage()).toPNG()) } catch {}
      try { if (w.activeTab) fs.writeFileSync(path.join(out, name + '-tab.png'), (await w.activeTab.wc.capturePage()).toPNG()) } catch {}
    }

    // ---- new tab page
    await sleep(1500)
    ok('newtab loaded', w.activeTab.wc.getURL().startsWith('ember://newtab'), w.activeTab.wc.getURL())
    const ntTitle = await w.activeTab.wc.executeJavaScript('document.querySelector("#greet")?.textContent || ""')
    ok('newtab greeting', /Test/.test(ntTitle), ntTitle)
    const shortcuts = await w.activeTab.wc.executeJavaScript('document.querySelectorAll(".sc").length')
    ok('newtab shortcuts', shortcuts >= 8, shortcuts)
    await shot('01-newtab')

    // ---- profile picture
    try {
      const { nativeImage } = require('electron')
      const img = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==').resize({ width: 256, height: 256 })
      fs.writeFileSync(ctx.accounts.avatarPath(acct.id), img.toPNG())
      w.sendUI('account', { ...acct, avatar: ctx.accounts.avatarDataUrl(acct.id) })
      await sleep(300)
      const bg = await w.ui.webContents.executeJavaScript('getComputedStyle(document.querySelector("#btn-profile")).backgroundImage')
      ok('profile picture in toolbar', /data:image\/png/.test(bg), bg.slice(0, 40))
      ok('profile picture on sign-in list', !!ctx.accounts.list()[0].avatar)
    } catch (e) { ok('profile picture', false, e.message) }

    // ---- chrome bookmark import (read-only)
    try {
      const chromeImport = require('./chrome-import')
      const profs = chromeImport.listProfiles()
      const n = ctx.current.store.mergeImportedBookmarks(chromeImport.readBookmarks(profs[0]?.dir || 'Default'))
      ok('chrome bookmark import', n >= 0, `${n} bookmarks from ${profs.length} profiles`)
      w.sendUI('bookmarks', ctx.current.store.data.bookmarks)
    } catch (e) { ok('chrome bookmark import', false, e.message) }

    // ---- navigation
    w.navigate('example.com')
    await waitLoad(w.activeTab.wc)
    ok('navigate example.com', /example\.com/.test(w.activeTab.wc.getURL()), w.activeTab.wc.getURL())
    const t2 = w.createTab('https://www.google.com/search?q=ember+browser', { active: true })
    await waitLoad(t2.wc)
    ok('google search tab', /google\./.test(t2.wc.getURL()) && w.tabs.length === 2, t2.wc.getURL())
    ok('user agent has no Electron', !/Electron/.test(await t2.wc.executeJavaScript('navigator.userAgent')))
    await sleep(800)
    await shot('02-google')
    w.selectTab(w.tabs[0].id)
    await sleep(300)

    // ---- history & bookmarks
    ok('history recorded', ctx.current.store.data.history.some(h => /example\.com/.test(h.url)))
    w.toggleBookmark()
    ok('bookmark add', !!ctx.current.store.findBookmarkByUrl(w.activeTab.wc.getURL()))

    // ---- MCP server direct
    const ai = ctx.ai
    const rpc = (body, mode = 'agent') => new Promise((resolve, reject) => {
      const data = JSON.stringify(body)
      const req = http.request({ host: '127.0.0.1', port: ai.port, path: `/mcp/${ai.token}/${w.id}/${mode}`, method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }, res => {
        let s = ''; res.on('data', c => s += c); res.on('end', () => { try { resolve(s ? JSON.parse(s) : null) } catch (e) { reject(e) } })
      })
      req.on('error', reject); req.end(data)
    })
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
    ok('mcp initialize', init?.result?.serverInfo?.name === 'ember-browser')
    const tl = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    ok('mcp tools/list (agent)', tl?.result?.tools?.length >= 15, tl?.result?.tools?.length)
    const tlc = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'chat')
    ok('mcp tools/list (chat is read-only)', tlc?.result?.tools?.length === 6, tlc?.result?.tools?.map(t => t.name).join(','))
    const bad = await (new Promise(resolve => { const r = http.request({ host: '127.0.0.1', port: ai.port, path: `/mcp/deadbeef/${w.id}/agent`, method: 'POST' }, res => resolve(res.statusCode)); r.end('{}') }))
    ok('mcp rejects bad token', bad === 404, bad)
    const pc = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_page_content', arguments: {} } })
    const pcText = pc?.result?.content?.[0]?.text || ''
    ok('tool get_page_content', /Example Domain/.test(pcText) && /\[1\]/.test(pcText), pcText.slice(0, 200))
    const ck = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'click', arguments: { element: 1 } } })
    await sleep(1500)
    ok('tool click (real input event)', !/example\.com\/?$/.test(w.activeTab.wc.getURL()) || /Clicked/.test(ck?.result?.content?.[0]?.text), (ck?.result?.content?.[0]?.text || '') + ' → ' + w.activeTab.wc.getURL())
    const sc = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'screenshot', arguments: {} } })
    ok('tool screenshot', sc?.result?.content?.[0]?.type === 'image' && sc.result.content[0].data.length > 1000)
    const js = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'run_javascript', arguments: { code: '1 + 2' } } })
    ok('tool run_javascript', js?.result?.content?.[0]?.text === '3', js?.result?.content?.[0]?.text)
    const ot = await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'open_tab', arguments: { url: 'https://example.org' } } })
    ok('tool open_tab', w.tabs.length === 3 && /example\.org/.test(w.activeTab.wc.getURL()), ot?.result?.content?.[0]?.text)
    const nav = await rpc({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'navigate', arguments: { url: 'https://example.com' } } }, 'chat')
    ok('chat mode blocks navigate', nav?.result?.isError === true)

    // ---- settings / internal pages
    const st = w.createTab('ember://settings/')
    await waitLoad(st.wc); await sleep(1500)
    const hasEmberApi = await st.wc.executeJavaScript('typeof window.ember?.call')
    ok('internal page API on ember://', hasEmberApi === 'function')
    const exampleApi = await w.tabs[0].wc.executeJavaScript('typeof window.ember')
    ok('no internal API on websites', exampleApi === 'undefined', exampleApi)
    await shot('03-settings')
    w.closeTab(st.id)

    // ---- shields engine
    ok('shields counter wired', typeof ctx.current.store.settings.blockedTotal === 'number', ctx.current.store.settings.blockedTotal)

    // ---- Claude end-to-end (uses the local claude CLI + subscription)
    if (!skipAI) {
      w.store.setSettings({ aiPanelOpen: true })
      w.sendUI('settings', w.store.settings)
      events.length = 0
      await ai.ask(w, { prompt: 'Reply with exactly the word PONG and nothing else.', mode: 'chat', includePage: false })
      await waitFor(() => events.some(e => e.type === 'done'), 120000)
      const text = events.filter(e => e.type === 'text').map(e => e.text).join('')
      const err = events.find(e => e.type === 'error')
      ok('claude chat (subscription via CLI)', /PONG/i.test(text), err ? 'error: ' + err.message : text)

      ai.reset(w.id)
      events.length = 0
      w.selectTab(w.tabs[0].id)
      await ai.ask(w, { prompt: 'Using your browser tools, open https://example.com in a NEW tab, read it with get_page_content, and tell me the exact main heading text. Be brief.', mode: 'agent', includePage: false })
      await waitFor(() => events.some(e => e.type === 'done'), 180000)
      const text2 = events.filter(e => e.type === 'text').map(e => e.text).join('')
      const acts = events.filter(e => e.type === 'activity').map(e => e.label)
      const err2 = events.find(e => e.type === 'error')
      ok('claude agent controls browser', /Example Domain/i.test(text2) && acts.length > 0, (err2 ? 'error: ' + err2.message + ' | ' : '') + `activities=${JSON.stringify(acts)} text=${text2.slice(0, 200)}`)
      await sleep(800)
      await shot('04-claude-agent')
    }
  } catch (e) {
    ok('selftest crashed', false, e.stack)
  }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2))
  console.log(`\n${results.filter(r => r.pass).length}/${results.length} passed`)
  setTimeout(() => app.exit(0), 500)
}

function waitLoad(wc, timeout = 20000) {
  return new Promise(resolve => {
    const t = setTimeout(resolve, timeout)
    const check = () => { if (!wc.isLoading()) { clearTimeout(t); setTimeout(resolve, 300) } else wc.once('did-stop-loading', check) }
    setTimeout(check, 200)
  })
}
async function waitFor(fn, timeout) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (fn()) return true; await sleep(250) }
  return false
}

module.exports = { run }
