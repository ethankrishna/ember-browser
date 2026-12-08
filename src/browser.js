// One Ember browser window: a BaseWindow containing the browser UI (toolbar,
// vertical tabs, AI panel) and one WebContentsView per tab.
const { BaseWindow, WebContentsView, Menu, clipboard, shell, nativeImage, dialog } = require('electron')
const path = require('path')

const NEW_TAB = 'ember://newtab/'
const INTERNAL_TITLES = { newtab: 'New Tab', settings: 'Settings', bookmarks: 'Bookmarks', history: 'History', extensions: 'Extensions' }

function normalizeInput(text) {
  text = String(text || '').trim()
  if (!text) return NEW_TAB
  if (/^(https?|file|ember|chrome-extension|about|data|view-source):/i.test(text)) return text
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i.test(text)) return 'http://' + text
  if (!/\s/.test(text) && /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return 'https://' + text
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(text)) return 'http://' + text
  return 'https://www.google.com/search?q=' + encodeURIComponent(text)
}

let nextWinId = 1

class BrowserWin {
  constructor(app, { urls, bounds } = {}) {
    this.app = app // shared context from main.js
    this.store = app.store
    this.ses = app.ses
    this.id = nextWinId++
    this.tabs = []
    this.activeTab = null
    this.insets = { left: 248, top: 84, right: 0, bottom: 0 }
    this.overlay = false
    this.htmlFullscreen = false
    this._syncQueued = false

    const b = bounds || this.store.settings.windowBounds || {}
    this.win = new BaseWindow({
      width: b.width || 1360, height: b.height || 880, x: b.x, y: b.y,
      minWidth: 640, minHeight: 420,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 17 },
      backgroundColor: '#17171b',
      title: 'Ember',
      show: false,
    })

    this.ui = new WebContentsView({
      webPreferences: {
        session: this.ses,
        preload: path.join(__dirname, 'preload-ui.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    this.ui.setBackgroundColor('#00000000')
    this.win.contentView.addChildView(this.ui)
    this.ui.webContents.loadFile(path.join(__dirname, '..', 'ui', 'browser.html'), { query: { win: String(this.id) } })
    this.ui.webContents.once('did-finish-load', () => {
      this.win.show()
      this.sendUI('init', this.app.uiInit(this))
      this.sync()
    })
    this.ui.webContents.on('render-process-gone', () => this.ui.webContents.reload())

    this.win.on('resize', () => this.layout())
    this.win.on('enter-full-screen', () => this.sendUI('fullscreen', true))
    this.win.on('leave-full-screen', () => { this.sendUI('fullscreen', false); if (this.htmlFullscreen) { this.htmlFullscreen = false; this.layout() } })
    this.win.on('focus', () => { this.app.setFocused(this); if (this.activeTab) this.app.extensions?.selectTab(this.activeTab.wc) })
    this.win.on('close', () => {
      if (this.app.windows.size === 1) this.saveSession()
      if (!this.win.isFullScreen()) this.store.setSettings({ windowBounds: this.win.getBounds() })
    })
    this.win.on('closed', () => {
      this.app.ai.reset(this.id)
      for (const t of this.tabs) { try { t.wc.close() } catch {} }
      try { this.ui.webContents.close() } catch {}
      this.app.windowClosed(this)
    })

    const list = urls && urls.length ? urls : [NEW_TAB]
    list.forEach((u, i) => {
      const spec = typeof u === 'string' ? { url: u } : u
      this.createTab(spec.url, { active: i === 0, pinned: spec.pinned })
    })
    this.layout()
  }

  // ------------------------------------------------------------ helpers
  sendUI(channel, payload) {
    if (!this.ui.webContents.isDestroyed()) this.ui.webContents.send(channel, payload)
  }

  normalizeInput(t) { return normalizeInput(t) }

  layout() {
    if (this.win.isDestroyed()) return
    const [w, h] = this.win.getContentSize()
    this.ui.setBounds({ x: 0, y: 0, width: w, height: h })
    if (!this.activeTab) return
    if (this.htmlFullscreen) {
      this.activeTab.view.setBounds({ x: 0, y: 0, width: w, height: h })
      this.activeTab.view.setBorderRadius(0)
    } else {
      const { left, top, right, bottom } = this.insets
      this.activeTab.view.setBounds({ x: left, y: top, width: Math.max(0, w - left - right), height: Math.max(0, h - top - bottom) })
      this.activeTab.view.setBorderRadius(10)
    }
  }

  setInsets(ins) {
    this.insets = { left: Math.round(ins.left), top: Math.round(ins.top), right: Math.round(ins.right), bottom: Math.round(ins.bottom) }
    this.layout()
  }

  setOverlay(on) {
    this.overlay = !!on
    if (on) this.win.contentView.addChildView(this.ui)
    else {
      if (this.activeTab) this.win.contentView.addChildView(this.activeTab.view)
      this.activeTab?.wc.focus()
    }
  }

  sync() {
    if (this._syncQueued) return
    this._syncQueued = true
    setTimeout(() => {
      this._syncQueued = false
      this.sendUI('state', this.state())
    }, 16)
  }

  tabInfo(t) {
    const wc = t.wc
    const url = wc.isDestroyed() ? '' : wc.getURL()
    let title = wc.isDestroyed() ? '' : wc.getTitle()
    let internal = null
    const m = url.match(/^ember:\/\/([a-z]+)/)
    if (m) { internal = m[1]; title = INTERNAL_TITLES[internal] || title }
    let host = ''
    try { host = new URL(url).hostname } catch {}
    return {
      id: t.id, url, title: title || url || 'New Tab', internal, host,
      favicon: internal ? null : t.favicon,
      loading: t.loading, audible: !wc.isDestroyed() && wc.isCurrentlyAudible(), muted: !wc.isDestroyed() && wc.isAudioMuted(),
      pinned: !!t.pinned, blocked: t.blocked, crashed: !!t.crashed,
      canGoBack: !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
      canGoForward: !wc.isDestroyed() && wc.navigationHistory.canGoForward(),
      bookmarked: !!(url && this.store.findBookmarkByUrl(url)),
      shieldsOn: this.app.shieldsOnFor(host),
      secure: url.startsWith('https:') || !!internal,
      zoom: wc.isDestroyed() ? 1 : wc.getZoomFactor(),
    }
  }

  state() {
    return { tabs: this.tabs.map(t => this.tabInfo(t)), activeId: this.activeTab?.id ?? null }
  }

  // ------------------------------------------------------------ tabs
  createTab(url = NEW_TAB, { active = true, index, pinned = false, opener } = {}) {
    const view = new WebContentsView({
      webPreferences: {
        session: this.ses,
        preload: path.join(__dirname, 'preload-tab.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        scrollBounce: true,
        spellcheck: true,
      },
    })
    view.setBackgroundColor('#ffffff')
    view.setBorderRadius(10)
    const wc = view.webContents
    const tab = { id: wc.id, view, wc, favicon: null, loading: true, blocked: 0, pinned }
    if (index == null) {
      index = this.tabs.length
      if (opener) {
        // open after the opener (and its other children) like Chrome
        const oi = this.tabs.indexOf(opener)
        if (oi >= 0) { index = oi + 1; while (index < this.tabs.length && this.tabs[index].openerId === opener.id) index++ }
      }
    }
    if (opener) tab.openerId = opener.id
    if (pinned) index = Math.min(index, this.tabs.filter(t => t.pinned).length)
    this.tabs.splice(index, 0, tab)
    this.app.registerTab(tab, this)
    this.wireTab(tab)
    try { this.app.extensions?.addTab(wc, this.win) } catch (e) { console.error(e) }
    wc.loadURL(normalizeInput(url)).catch(() => {})
    if (active || !this.activeTab) this.selectTab(tab.id)
    this.sync()
    return tab
  }

  wireTab(tab) {
    const wc = tab.wc
    wc.on('page-title-updated', (_e, title) => { this.store.updateHistoryTitle(wc.getURL(), title); this.sync() })
    wc.on('page-favicon-updated', (_e, favs) => { tab.favicon = favs[0] || null; this.sync() })
    wc.on('did-start-loading', () => { tab.loading = true; tab.crashed = false; this.sync() })
    wc.on('did-stop-loading', () => { tab.loading = false; this.sync() })
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) { tab.blocked = 0; tab.favicon = null }
    })
    wc.on('did-navigate', (_e, url) => { this.store.addHistory(url, wc.getTitle()); this.sync() })
    wc.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain) { this.store.addHistory(url, wc.getTitle()); this.sync() } })
    wc.on('audio-state-changed', () => this.sync())
    wc.on('render-process-gone', () => { tab.crashed = true; tab.loading = false; this.sync() })
    wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
      if (!isMain || code === -3) return // -3 = aborted
      const q = new URLSearchParams({ code: String(code), desc, url })
      wc.loadURL('ember://error/?' + q.toString()).catch(() => {})
    })
    wc.on('enter-html-full-screen', () => { this.htmlFullscreen = true; if (!this.win.isFullScreen()) this.win.setFullScreen(true); this.win.contentView.addChildView(tab.view); this.layout() })
    wc.on('leave-html-full-screen', () => { this.htmlFullscreen = false; if (this.win.isFullScreen()) this.win.setFullScreen(false); this.layout() })
    wc.on('found-in-page', (_e, r) => this.sendUI('find-result', { active: r.activeMatchOrdinal, total: r.matches }))
    wc.on('context-menu', (_e, params) => this.showContextMenu(tab, params))
    wc.on('zoom-changed', (_e, dir) => { const z = wc.getZoomLevel(); wc.setZoomLevel(dir === 'in' ? Math.min(z + 0.5, 5) : Math.max(z - 0.5, -4)); this.sync() })

    wc.setWindowOpenHandler(({ url, disposition, features }) => {
      if (disposition === 'new-window' && features) {
        // Real popup (e.g. "Sign in with Google") — keep the opener relationship.
        return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 700, backgroundColor: '#ffffff', autoHideMenuBar: true } }
      }
      this.createTab(url, { active: disposition !== 'background-tab', opener: tab })
      return { action: 'deny' }
    })
    wc.on('did-create-window', (child) => {
      child.webContents.setWindowOpenHandler(({ url }) => { this.createTab(url, { opener: tab }); return { action: 'deny' } })
    })
  }

  selectTab(id) {
    const tab = this.tabs.find(t => t.id === id)
    if (!tab) return
    const prev = this.activeTab
    if (prev && prev !== tab && !prev.view.webContents.isDestroyed()) this.win.contentView.removeChildView(prev.view)
    this.activeTab = tab
    this.win.contentView.addChildView(tab.view)
    if (this.overlay) this.win.contentView.addChildView(this.ui)
    this.layout()
    if (!this.overlay) {
      const url = tab.wc.getURL()
      if (!url || url.startsWith(NEW_TAB)) this.sendUI('focus-omnibox')
      else tab.wc.focus()
    }
    try { this.app.extensions?.selectTab(tab.wc) } catch {}
    this.sendUI('find-close')
    this.sync()
  }

  closeTab(id) {
    const i = this.tabs.findIndex(t => t.id === id)
    if (i < 0) return
    const tab = this.tabs[i]
    const url = tab.wc.getURL()
    if (url && !url.startsWith(NEW_TAB)) {
      this.store.data.closedTabs.push({ url, title: tab.wc.getTitle() })
      if (this.store.data.closedTabs.length > 25) this.store.data.closedTabs.shift()
    }
    this.tabs.splice(i, 1)
    if (this.activeTab === tab) {
      this.activeTab = null
      this.win.contentView.removeChildView(tab.view)
      // Prefer the opener / neighbour, like Chrome.
      const sibling = this.tabs[i]?.openerId != null && this.tabs[i].openerId === tab.openerId ? this.tabs[i] : null
      const opener = tab.openerId != null ? this.tabs.find(t => t.id === tab.openerId) : null
      const next = sibling || opener || this.tabs[Math.min(i, this.tabs.length - 1)]
      if (next) this.selectTab(next.id)
    }
    this.app.unregisterTab(tab)
    try { tab.wc.close() } catch {}
    if (!this.tabs.length) { this.win.close(); return }
    this.sync()
  }

  moveTab(id, toIndex) {
    const i = this.tabs.findIndex(t => t.id === id)
    if (i < 0) return
    const [t] = this.tabs.splice(i, 1)
    const pinnedCount = this.tabs.filter(x => x.pinned).length
    toIndex = t.pinned ? Math.min(toIndex, pinnedCount) : Math.max(toIndex, pinnedCount)
    this.tabs.splice(Math.max(0, Math.min(toIndex, this.tabs.length)), 0, t)
    this.sync()
  }

  togglePin(id) {
    const t = this.tabs.find(t => t.id === id)
    if (!t) return
    t.pinned = !t.pinned
    const others = this.tabs.filter(x => x !== t)
    const pinnedCount = others.filter(x => x.pinned).length
    others.splice(t.pinned ? pinnedCount : pinnedCount, 0, t)
    this.tabs = others
    this.sync()
  }

  reopenClosedTab() {
    const c = this.store.data.closedTabs.pop()
    if (c) this.createTab(c.url)
  }

  cycleTab(dir) {
    if (!this.activeTab || this.tabs.length < 2) return
    const i = this.tabs.indexOf(this.activeTab)
    this.selectTab(this.tabs[(i + dir + this.tabs.length) % this.tabs.length].id)
  }

  selectIndex(n) {
    const t = n === 9 ? this.tabs[this.tabs.length - 1] : this.tabs[n - 1]
    if (t) this.selectTab(t.id)
  }

  navigate(text, { newTab = false } = {}) {
    const url = normalizeInput(text)
    if (newTab || !this.activeTab) return this.createTab(url)
    this.activeTab.wc.loadURL(url).catch(() => {})
    this.activeTab.wc.focus()
  }

  saveSession() {
    this.store.data.session = this.tabs
      .map(t => ({ url: t.wc.getURL(), pinned: !!t.pinned }))
      .filter(t => t.url && !t.url.startsWith('ember://error'))
    this.store.flush()
  }

  // ------------------------------------------------------------ menus
  tabContextMenu(id) {
    const t = this.tabs.find(t => t.id === id)
    if (!t) return
    const idx = this.tabs.indexOf(t)
    Menu.buildFromTemplate([
      { label: 'New Tab Below', click: () => this.createTab(NEW_TAB, { index: idx + 1 }) },
      { type: 'separator' },
      { label: 'Reload', click: () => t.wc.reload() },
      { label: 'Duplicate', click: () => this.createTab(t.wc.getURL(), { index: idx + 1 }) },
      { label: t.pinned ? 'Unpin Tab' : 'Pin Tab', click: () => this.togglePin(id) },
      { label: t.wc.isAudioMuted() ? 'Unmute Site' : 'Mute Site', click: () => { t.wc.setAudioMuted(!t.wc.isAudioMuted()); this.sync() } },
      { type: 'separator' },
      { label: 'Summarize with Claude', click: () => { this.selectTab(id); this.sendUI('ai:quick', 'summarize') } },
      { label: 'Bookmark Tab', click: () => this.toggleBookmark(t) },
      { label: 'Move Tab to New Window', enabled: this.tabs.length > 1, click: () => { const url = t.wc.getURL(); this.closeTab(id); this.app.openWindow({ urls: [url] }) } },
      { type: 'separator' },
      { label: 'Close Tab', click: () => this.closeTab(id) },
      { label: 'Close Other Tabs', enabled: this.tabs.length > 1, click: () => this.tabs.filter(x => x !== t && !x.pinned).forEach(x => this.closeTab(x.id)) },
      { label: 'Close Tabs Below', enabled: idx < this.tabs.length - 1, click: () => this.tabs.slice(idx + 1).forEach(x => this.closeTab(x.id)) },
    ]).popup({ window: this.win })
  }

  toggleBookmark(t = this.activeTab) {
    if (!t) return
    const url = t.wc.getURL()
    if (!url || url.startsWith('ember://')) return
    const existing = this.store.findBookmarkByUrl(url)
    if (existing) this.store.removeBookmark(existing.id)
    else this.store.addBookmark({ title: t.wc.getTitle(), url, folderId: 'bar' })
    this.app.broadcastBookmarks()
    this.sendUI('toast', existing ? 'Bookmark removed' : 'Bookmarked')
  }

  bookmarkFolderMenu(folderId, x, y) {
    let node = null
    for (const n of this.store.walk()) if (n.id === folderId) { node = n; break }
    if (!node) return
    const build = (children) => children.length ? children.map(c => c.type === 'folder'
      ? { label: c.title || 'Folder', submenu: build(c.children || []) }
      : { label: (c.title || c.url).slice(0, 70), icon: undefined, click: (_mi, _w, ev) => this.navigate(c.url, { newTab: ev.metaKey }) })
      : [{ label: '(empty)', enabled: false }]
    const items = build(node.children || [])
    if ((node.children || []).some(c => c.url)) {
      items.push({ type: 'separator' }, { label: 'Open All', click: () => node.children.filter(c => c.url).forEach((c, i) => this.createTab(c.url, { active: i === 0 })) })
    }
    Menu.buildFromTemplate(items).popup({ window: this.win, x: Math.round(x), y: Math.round(y) })
  }

  showContextMenu(tab, p) {
    const wc = tab.wc
    const items = []
    const sel = (p.selectionText || '').trim()
    const short = sel.length > 28 ? sel.slice(0, 27) + '…' : sel
    if (p.linkURL) {
      items.push(
        { label: 'Open Link in New Tab', click: () => this.createTab(p.linkURL, { active: false, opener: tab }) },
        { label: 'Open Link in New Window', click: () => this.app.openWindow({ urls: [p.linkURL] }) },
        { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) },
        { label: 'Ask Claude about this link', click: () => this.sendUI('ai:quick', { prompt: `What is at this link and is it worth opening? ${p.linkURL}` }) },
        { type: 'separator' })
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push(
        { label: 'Open Image in New Tab', click: () => this.createTab(p.srcURL, { active: false, opener: tab }) },
        { label: 'Save Image As…', click: () => wc.downloadURL(p.srcURL) },
        { label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) },
        { label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) },
        { type: 'separator' })
    }
    if (p.isEditable) {
      if (p.misspelledWord && p.dictionarySuggestions?.length) {
        for (const s of p.dictionarySuggestions.slice(0, 4)) items.push({ label: s, click: () => wc.replaceMisspelling(s) })
        items.push({ type: 'separator' })
      }
      if (sel) {
        items.push({
          label: 'Rewrite with Claude',
          submenu: [
            ['Improve writing', 'Improve the writing of this text, keeping the meaning and language.'],
            ['Fix spelling & grammar', 'Fix spelling and grammar only.'],
            ['Make shorter', 'Make this text more concise.'],
            ['Make longer', 'Expand this text with a bit more detail.'],
            ['More professional', 'Rewrite this in a professional tone.'],
            ['More casual', 'Rewrite this in a casual, friendly tone.'],
          ].map(([label, instr]) => ({ label, click: () => this.rewriteSelection(tab, sel, instr) })),
        }, { type: 'separator' })
      }
      items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' }, { type: 'separator' })
    } else if (sel) {
      items.push(
        { role: 'copy' },
        { label: `Search Google for “${short}”`, click: () => this.createTab('https://www.google.com/search?q=' + encodeURIComponent(sel), { opener: tab }) },
        { type: 'separator' },
        { label: `Ask Claude about “${short}”`, click: () => this.sendUI('ai:quick', { prompt: `Explain this: "${sel}"` }) },
        { label: 'Translate with Claude', click: () => this.sendUI('ai:quick', { prompt: `Translate this into English (or into Spanish if it is already English), and briefly note anything idiomatic:\n\n"${sel}"` }) },
        { label: 'Summarize selection', click: () => this.sendUI('ai:quick', { prompt: `Summarize this:\n\n"${sel}"` }) },
        { type: 'separator' })
    }
    if (!p.linkURL && !sel && !p.isEditable) {
      items.push(
        { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: 'Reload', click: () => wc.reload() },
        { type: 'separator' },
        { label: 'Summarize Page with Claude', click: () => this.sendUI('ai:quick', 'summarize') },
        { label: 'Ask Claude about this page', click: () => this.sendUI('ai:quick', 'focus') },
        { type: 'separator' },
        { label: 'Save Page As…', click: async () => {
          const r = await dialog.showSaveDialog({ defaultPath: (wc.getTitle() || 'page').replace(/[/:]/g, '-') + '.html' })
          if (!r.canceled && r.filePath) wc.savePage(r.filePath, 'HTMLComplete').catch(() => {})
        } },
        { label: 'Print…', click: () => wc.print() },
        { label: 'View Page Source', click: () => this.createTab('view-source:' + wc.getURL(), { opener: tab }) },
        { type: 'separator' })
    }
    try {
      const ext = this.app.extensions?.getContextMenuItems(wc, p) || []
      if (ext.length) items.push(...ext, { type: 'separator' })
    } catch {}
    items.push({ label: 'Inspect', click: () => { wc.inspectElement(p.x, p.y); if (wc.isDevToolsOpened()) wc.devToolsWebContents?.focus() } })
    Menu.buildFromTemplate(items).popup({ window: this.win })
  }

  async rewriteSelection(tab, text, instruction) {
    this.sendUI('toast', 'Claude is rewriting…')
    try {
      const out = await this.app.ai.quick(`${instruction}\nReturn ONLY the rewritten text, with no preamble, quotes or explanation.\n\nText:\n${text}`, { model: this.store.settings.aiModel })
      if (tab.wc.isDestroyed()) return
      tab.wc.focus()
      await tab.wc.insertText(String(out).trim())
      this.sendUI('toast', 'Rewritten ✓')
    } catch (e) {
      this.sendUI('toast', 'Rewrite failed: ' + e.message)
    }
  }

  // ------------------------------------------------------------ find
  find(text, { forward = true, findNext = false } = {}) {
    if (!this.activeTab) return
    if (!text) { this.activeTab.wc.stopFindInPage('clearSelection'); this.sendUI('find-result', { active: 0, total: 0 }); return }
    this.activeTab.wc.findInPage(text, { forward, findNext })
  }

  stopFind() { this.activeTab?.wc.stopFindInPage('clearSelection') }

  zoom(dir) {
    const wc = this.activeTab?.wc
    if (!wc) return
    if (dir === 0) wc.setZoomLevel(0)
    else wc.setZoomLevel(Math.max(-4, Math.min(5, wc.getZoomLevel() + dir * 0.5)))
    this.sync()
  }
}

module.exports = { BrowserWin, normalizeInput, NEW_TAB }
