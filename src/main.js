const { app, BrowserWindow, session, protocol, net, ipcMain, Menu, dialog, shell, nativeTheme, nativeImage } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { pathToFileURL } = require('url')
const { execFile } = require('child_process')

if (process.env.EMBER_USER_DATA) app.setPath('userData', process.env.EMBER_USER_DATA)

const { Accounts } = require('./accounts')
const { ProfileStore } = require('./store')
const { BrowserWin, normalizeInput, NEW_TAB } = require('./browser')
const { AIController, findClaude } = require('./ai')
const { attachShields } = require('./shields')
const chromeImport = require('./chrome-import')

const PAGES_DIR = path.join(__dirname, '..', 'pages')
const UI_DIR = path.join(__dirname, '..', 'ui')

protocol.registerSchemesAsPrivileged([
  { scheme: 'ember', privileges: { standard: true, secure: true, supportFetchAPI: true, allowServiceWorkers: false, corsEnabled: true } },
])

app.setName('Ember')
const CHROME_MAJOR = process.versions.chrome.split('.')[0]
const UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`
app.userAgentFallback = UA
nativeTheme.themeSource = 'dark'

if (!process.env.EMBER_SELFTEST && !app.requestSingleInstanceLock()) { app.quit() }

// ------------------------------------------------------------------ state
let accounts
let ai
let loginWin = null
let current = null // { account, store, ses, extensions, ... }
const windows = new Set()
const tabRegistry = new Map() // webContents id -> { tab, win }
let focusedWin = null
const pendingUrls = []
const sessionInit = new Map() // partition -> { extensions }
const downloads = []

function focused() {
  if (focusedWin && windows.has(focusedWin)) return focusedWin
  return [...windows][windows.size - 1] || null
}

// ------------------------------------------------------------------ app context shared with windows
function makeCtx() {
  return {
    get store() { return current.store },
    get ses() { return current.ses },
    get extensions() { return current.extensions },
    ai,
    windows,
    openWindow,
    windowClosed(w) {
      windows.delete(w)
      if (focusedWin === w) focusedWin = null
    },
    setFocused(w) { focusedWin = w },
    registerTab(tab, win) { tabRegistry.set(tab.id, { tab, win }) },
    unregisterTab(tab) { tabRegistry.delete(tab.id) },
    shieldsOnFor,
    broadcastBookmarks,
    uiInit(win) {
      return {
        winId: win.id,
        account: publicAccount(current.account),
        settings: current.store.settings,
        bookmarks: current.store.data.bookmarks,
        claude: ai.status(),
        downloads: downloads.map(publicDownload),
      }
    },
  }
}

function publicAccount(a) { return { id: a.id, name: a.name, username: a.username, color: a.color, avatar: accounts.avatarDataUrl(a.id) } }

function accountChanged() {
  current.account = accounts.get(current.account.id)
  const pub = publicAccount(current.account)
  for (const x of windows) x.sendUI('account', pub)
  broadcastPages('account-changed', pub)
}

async function pickAvatar(win) {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'heic', 'webp', 'gif', 'tiff'] }] })
  if (r.canceled || !r.filePaths[0]) return false
  let img = nativeImage.createFromPath(r.filePaths[0])
  if (img.isEmpty()) throw new Error('Couldn’t read that image. Try a JPG or PNG.')
  const { width, height } = img.getSize()
  const side = Math.min(width, height)
  img = img.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side }).resize({ width: 256, height: 256, quality: 'best' })
  require('fs').writeFileSync(accounts.avatarPath(current.account.id), img.toPNG())
  accountChanged()
  return true
}

function shieldsOnFor(host) {
  if (!current) return false
  const s = current.store.settings
  return s.shieldsEnabled && !!host && !s.shieldsDisabledHosts.includes(host)
}

function broadcastBookmarks() {
  for (const w of windows) { w.sendUI('bookmarks', current.store.data.bookmarks); w.sync() }
  broadcastPages('bookmarks-changed')
}

function broadcastSettings() {
  for (const w of windows) { w.sendUI('settings', current.store.settings); w.sync() }
  broadcastPages('settings-changed')
}

function broadcastPages(ch, payload) {
  for (const { tab } of tabRegistry.values()) {
    if (!tab.wc.isDestroyed() && tab.wc.getURL().startsWith('ember://')) tab.wc.send('page:' + ch, payload)
  }
}

function openWindow(opts = {}) {
  const w = new BrowserWin(makeCtx(), opts)
  windows.add(w)
  focusedWin = w
  return w
}

// ------------------------------------------------------------------ login
function showLogin() {
  if (loginWin && !loginWin.isDestroyed()) { loginWin.focus(); return }
  loginWin = new BrowserWindow({
    width: 980, height: 660, minWidth: 760, minHeight: 560,
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#121216', show: false, title: 'Ember — Sign in',
    webPreferences: { preload: path.join(__dirname, 'preload-login.js'), sandbox: true, contextIsolation: true },
  })
  loginWin.loadFile(path.join(UI_DIR, 'login.html'))
  loginWin.once('ready-to-show', () => loginWin.show())
  loginWin.on('closed', () => { loginWin = null; if (!current && !process.env.EMBER_SELFTEST) app.quit() })
}

ipcMain.handle('login:list', () => ({ accounts: accounts.list(), chromeProfiles: chromeImport.listProfiles() }))
ipcMain.handle('login:create', async (_e, data) => {
  try {
    const acct = accounts.create(data)
    if (data.remember) accounts.setAutoLogin(acct.id)
    await startSession(acct, { importChrome: data.importChrome, chromeProfile: data.chromeProfile, firstRun: true })
    return { ok: true }
  } catch (e) { return { ok: false, error: e.message } }
})
ipcMain.handle('login:login', async (_e, { id, password, remember }) => {
  if (!accounts.verify(id, password)) return { ok: false, error: 'Incorrect password. Try again.' }
  accounts.setAutoLogin(remember ? id : null)
  await startSession(accounts.get(id))
  return { ok: true }
})

// ------------------------------------------------------------------ session per account
async function startSession(account, { importChrome = false, chromeProfile = 'Default', firstRun = false } = {}) {
  const partition = accounts.partitionFor(account.id)
  const ses = session.fromPartition(partition)
  const dir = accounts.dirFor(account.id)
  const store = new ProfileStore(dir)
  current = { account, store, ses, dir, extensions: null }
  ses.setUserAgent(UA)

  let init = sessionInit.get(partition)
  if (!init) {
    init = {}
    sessionInit.set(partition, init)
    registerEmberProtocol(ses, () => current)
    setupPermissions(ses)
    setupDownloads(ses)
    try {
      const { ElectronChromeExtensions } = require('electron-chrome-extensions')
      ElectronChromeExtensions.handleCRXProtocol(ses)
      init.extensions = new ElectronChromeExtensions({
        session: ses,
        license: 'GPL-3.0',
        async createTab(details) {
          const w = (details.windowId && [...windows].find(x => x.win.id === details.windowId)) || focused() || openWindow({ urls: [] })
          const t = w.createTab(details.url || NEW_TAB, { active: details.active !== false })
          return [t.wc, w.win]
        },
        selectTab(wc) { const r = tabRegistry.get(wc.id); if (r) r.win.selectTab(r.tab.id) },
        removeTab(wc) { const r = tabRegistry.get(wc.id); if (r) r.win.closeTab(r.tab.id) },
        async createWindow(details) {
          const urls = Array.isArray(details.url) ? details.url : details.url ? [details.url] : [NEW_TAB]
          return openWindow({ urls }).win
        },
        removeWindow(win) { const w = [...windows].find(x => x.win === win); w?.win.close() },
        requestPermissions: async () => true,
      })
      init.extensions.on('browser-action-popup-created', () => {})
    } catch (e) { console.error('[extensions] init failed', e) }

    try {
      const { installChromeWebStore } = require('electron-chrome-web-store')
      await installChromeWebStore({ session: ses, extensionsPath: path.join(dir, 'Extensions'), allowUnpackedExtensions: true, autoUpdate: true })
    } catch (e) { console.error('[webstore] init failed', e) }

    attachShields(ses, app.getPath('userData'), {
      isEnabledForWebContents(id) {
        const r = tabRegistry.get(id)
        if (!r) return current?.store.settings.shieldsEnabled
        let host = ''
        try { host = new URL(r.tab.wc.getURL()).hostname } catch {}
        return shieldsOnFor(host)
      },
      onBlocked(id) {
        const r = tabRegistry.get(id)
        if (r) { r.tab.blocked++; r.win.sync() }
        if (current) { current.store.data.settings.blockedTotal++; current.store.save() }
      },
    })
  }
  current.extensions = init.extensions

  if (firstRun && importChrome) {
    store.setSettings({ chromeProfile })
    try { store.mergeImportedBookmarks(chromeImport.readBookmarks(chromeProfile)) } catch (e) { console.error('bookmark import failed', e.message) }
  } else if (store.settings.chromeProfile && store.settings.autoSyncChrome !== false && !firstRun) {
    // Keep pulling in new Chrome bookmarks each launch.
    try { store.mergeImportedBookmarks(chromeImport.readBookmarks(store.settings.chromeProfile)) } catch {}
  }

  if (loginWin && !loginWin.isDestroyed()) { const lw = loginWin; loginWin = null; lw.close() }

  let urls = []
  if (store.settings.restoreTabs && store.data.session?.length) urls = store.data.session
  if (pendingUrls.length) urls = [...urls, ...pendingUrls.splice(0)]
  const w = openWindow({ urls })
  if (firstRun && importChrome) importChromeExtensions(chromeProfile, w).catch(() => {})
  buildMenu()
}

async function signOut() {
  if (!current) return
  for (const w of [...windows]) { w.saveSession(); w.win.close() }
  current.store.flush()
  accounts.setAutoLogin(null)
  current = null
  buildMenu()
  showLogin()
}

// ------------------------------------------------------------------ ember:// protocol
function registerEmberProtocol(ses, getCurrent) {
  ses.protocol.handle('ember', async (req) => {
    const u = new URL(req.url)
    const host = u.hostname
    let file
    if (host === 'wallpaper') {
      const cur = getCurrent()
      const name = fs.readdirSync(cur.dir).find(f => f.startsWith('wallpaper-custom'))
      if (!name) return new Response('not found', { status: 404 })
      file = path.join(cur.dir, name)
    } else if (u.pathname === '/' || u.pathname === '') {
      const page = host === 'extensions' ? 'settings' : host
      file = path.join(PAGES_DIR, page + '.html')
    } else {
      file = path.normalize(path.join(PAGES_DIR, decodeURIComponent(u.pathname)))
      if (!file.startsWith(PAGES_DIR + path.sep)) return new Response('forbidden', { status: 403 })
    }
    if (!fs.existsSync(file)) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(file).toString())
  })
}

// ------------------------------------------------------------------ permissions
const grants = new Map()
function setupPermissions(ses) {
  const ASK = new Set(['media', 'geolocation', 'notifications', 'midiSysex', 'hid', 'serial', 'usb', 'idle-detection', 'display-capture'])
  ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    const origin = (() => { try { return new URL(details.requestingUrl || wc.getURL()).origin } catch { return '' } })()
    if (origin.startsWith('chrome-extension://') || origin.startsWith('ember://')) return callback(true)
    if (!ASK.has(permission)) return callback(true)
    const key = origin + '|' + permission
    if (grants.has(key)) return callback(grants.get(key))
    const r = tabRegistry.get(wc.id)
    const what = permission === 'media' ? (details.mediaTypes || []).join(' & ') || 'camera/microphone' : permission
    const { response } = await dialog.showMessageBox(r?.win.win || undefined, {
      type: 'question', buttons: ['Allow', 'Block'], defaultId: 0, cancelId: 1,
      message: `${origin.replace(/^https?:\/\//, '')} wants to use your ${what}`,
    })
    grants.set(key, response === 0)
    callback(response === 0)
  })
  ses.setPermissionCheckHandler((wc, permission, origin) => {
    const key = origin + '|' + permission
    if (grants.has(key)) return grants.get(key)
    return !['media', 'geolocation', 'notifications'].includes(permission) || String(origin).startsWith('chrome-extension://')
  })
}

// ------------------------------------------------------------------ downloads
function publicDownload(d) { return { id: d.id, name: d.name, received: d.received, total: d.total, state: d.state, path: d.path } }
function setupDownloads(ses) {
  ses.on('will-download', (_e, item) => {
    if (item.getURL().startsWith('chrome-extension://') || /clients2\.google|chromewebstore/.test(item.getURL()) && item.getFilename().endsWith('.crx')) return
    const dir = app.getPath('downloads')
    let name = item.getFilename() || 'download'
    let p = path.join(dir, name)
    const ext = path.extname(name), base = path.basename(name, ext)
    for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`)
    item.setSavePath(p)
    const d = { id: Date.now() + Math.random(), name: path.basename(p), received: 0, total: item.getTotalBytes(), state: 'progressing', path: p }
    downloads.unshift(d)
    if (downloads.length > 30) downloads.pop()
    const push = () => { for (const w of windows) w.sendUI('downloads', downloads.map(publicDownload)) }
    item.on('updated', (_ev, state) => { d.received = item.getReceivedBytes(); d.total = item.getTotalBytes(); d.state = state === 'interrupted' ? 'interrupted' : 'progressing'; push() })
    item.once('done', (_ev, state) => {
      d.state = state; d.received = item.getReceivedBytes(); push()
      if (state === 'completed') { app.dock?.downloadFinished(p); focused()?.sendUI('toast', `Downloaded ${d.name}`) }
    })
    push()
    focused()?.sendUI('toast', `Downloading ${d.name}…`)
  })
}

// ------------------------------------------------------------------ suggestions
async function suggest(text) {
  text = String(text || '').trim()
  const out = []
  if (!current) return out
  const store = current.store
  if (!text) return out
  const seen = new Set()
  const add = (s) => { if (!seen.has(s.url || s.text)) { seen.add(s.url || s.text); out.push(s) } }
  const looksUrl = normalizeInput(text).indexOf('google.com/search?') === -1
  add(looksUrl ? { kind: 'url', text, url: normalizeInput(text) } : { kind: 'search', text, url: normalizeInput(text) })
  if (text.length > 1) add({ kind: 'ai', text, url: null })
  for (const b of store.searchBookmarks(text, 3)) add({ kind: 'bookmark', text: b.title, url: b.url })
  for (const h of store.searchHistory(text, 4)) add({ kind: 'history', text: h.title, url: h.url })
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 1200)
    const r = await net.fetch('https://suggestqueries.google.com/complete/search?client=chrome&hl=en&q=' + encodeURIComponent(text), { signal: ctrl.signal })
    clearTimeout(t)
    const j = JSON.parse(await r.text())
    for (const s of (j[1] || []).slice(0, 6)) add({ kind: 'search', text: s, url: normalizeInput(s) })
  } catch {}
  return out.slice(0, 10)
}

// ------------------------------------------------------------------ UI commands (browser chrome)
function winForSender(sender) {
  for (const w of windows) if (w.ui.webContents === sender) return w
  return null
}

ipcMain.handle('ui:cmd', async (e, name, ...a) => {
  const w = winForSender(e.sender)
  if (!w || !current) return
  const t = w.activeTab
  switch (name) {
    case 'newTab': return void w.createTab(a[0] || NEW_TAB)
    case 'selectTab': return w.selectTab(a[0])
    case 'closeTab': return w.closeTab(a[0])
    case 'moveTab': return w.moveTab(a[0], a[1])
    case 'tabMenu': return w.tabContextMenu(a[0])
    case 'navigate': return void w.navigate(a[0], { newTab: !!a[1] })
    case 'back': return t?.wc.navigationHistory.goBack()
    case 'forward': return t?.wc.navigationHistory.goForward()
    case 'reload': return a[0] ? t?.wc.reloadIgnoringCache() : t?.wc.reload()
    case 'stop': return t?.wc.stop()
    case 'home': return t?.wc.loadURL(NEW_TAB)
    case 'insets': return w.setInsets(a[0])
    case 'overlay': return w.setOverlay(a[0])
    case 'focusTab': return t?.wc.focus()
    case 'suggest': return suggest(a[0])
    case 'toggleBookmark': return w.toggleBookmark()
    case 'bookmarkFolder': return w.bookmarkFolderMenu(a[0], a[1], a[2])
    case 'bookmarkContext': {
      const id = a[0]
      Menu.buildFromTemplate([
        { label: 'Open in New Tab', click: () => { for (const n of current.store.walk()) if (n.id === id && n.url) w.createTab(n.url, { active: false }) } },
        { label: 'Edit…', click: () => w.createTab('ember://bookmarks/#edit=' + id) },
        { label: 'Delete', click: () => { current.store.removeBookmark(id); broadcastBookmarks() } },
        { type: 'separator' },
        { label: 'Bookmark Manager', click: () => w.createTab('ember://bookmarks/') },
      ]).popup({ window: w.win })
      return
    }
    case 'setSettings': current.store.setSettings(pickSettings(a[0])); broadcastSettings(); return current.store.settings
    case 'toggleShields': {
      const host = a[0]
      const s = current.store.settings
      const set = new Set(s.shieldsDisabledHosts)
      set.has(host) ? set.delete(host) : set.add(host)
      current.store.setSettings({ shieldsDisabledHosts: [...set] })
      broadcastSettings()
      t?.wc.reload()
      return
    }
    case 'find': return w.find(a[0], a[1] || {})
    case 'stopFind': return w.stopFind()
    case 'zoom': return w.zoom(a[0])
    case 'profileMenu': return profileMenu(w)
    case 'appMenu': return appMenu(w)
    case 'openDownload': return shell.openPath(a[0])
    case 'showDownload': return shell.showItemInFolder(a[0])
    case 'clearDownloads': downloads.splice(0, downloads.length, ...downloads.filter(d => d.state === 'progressing')); for (const x of windows) x.sendUI('downloads', downloads.map(publicDownload)); return
    case 'ai:ask': return ai.ask(w, a[0])
    case 'ai:stop': return ai.stop(w.id)
    case 'ai:reset': return ai.reset(w.id)
    case 'ai:confirm': return ai.answerConfirm(a[0], a[1])
    case 'ai:status': return ai.status()
  }
})

const SETTINGS_KEYS = ['wallpaper', 'showBookmarksBar', 'sidebarPinned', 'aiPanelOpen', 'aiModel', 'aiPermission', 'aiIncludePage', 'shieldsEnabled', 'shieldsDisabledHosts', 'chromeProfile', 'showStats', 'restoreTabs', 'autoSyncChrome', 'aiPanelWidth', 'aiMode', 'ntpShortcuts', 'ntpClock']
function pickSettings(p) {
  const out = {}
  for (const k of SETTINGS_KEYS) if (p && k in p) out[k] = p[k]
  return out
}

function profileMenu(w) {
  const others = accounts.list().filter(a => a.id !== current.account.id)
  Menu.buildFromTemplate([
    { label: `${current.account.name}  (@${current.account.username})`, enabled: false },
    { type: 'separator' },
    { label: 'Manage Ember Account…', click: () => w.createTab('ember://settings/#account') },
    { label: 'Gmail', click: () => w.createTab('https://mail.google.com/') },
    { label: 'Google Account', click: () => w.createTab('https://myaccount.google.com/') },
    { type: 'separator' },
    ...(others.length ? [{ label: 'Switch Account', submenu: others.map(o => ({ label: `${o.name} (@${o.username})`, click: () => signOut() })) }] : []),
    { label: 'Add Account…', click: () => signOut() },
    { label: 'Sign Out', click: () => signOut() },
  ]).popup({ window: w.win })
}

function appMenu(w) {
  const t = w.activeTab
  Menu.buildFromTemplate([
    { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => w.createTab() },
    { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => openWindow() },
    { type: 'separator' },
    { label: 'History', accelerator: 'CmdOrCtrl+Y', click: () => w.createTab('ember://history/') },
    { label: 'Bookmarks', accelerator: 'CmdOrCtrl+Alt+B', click: () => w.createTab('ember://bookmarks/') },
    { label: 'Extensions', click: () => w.createTab('ember://settings/#extensions') },
    { label: 'Chrome Web Store', click: () => w.createTab('https://chromewebstore.google.com/') },
    { type: 'separator' },
    { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => w.zoom(1) },
    { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => w.zoom(-1) },
    { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => w.zoom(0) },
    { type: 'separator' },
    { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => w.sendUI('find-open') },
    { label: 'Print…', accelerator: 'CmdOrCtrl+P', enabled: !!t, click: () => t.wc.print() },
    { label: 'Developer Tools', accelerator: 'CmdOrCtrl+Alt+I', enabled: !!t, click: () => t.wc.toggleDevTools() },
    { type: 'separator' },
    { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => w.createTab('ember://settings/') },
  ]).popup({ window: w.win })
}

// ------------------------------------------------------------------ internal page API (ember:// pages only)
let bingCache = null
async function bingWallpaper() {
  const today = new Date().toDateString()
  if (bingCache && bingCache.day === today) return bingCache
  const r = await net.fetch('https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=en-US')
  const j = await r.json()
  const img = j.images[0]
  bingCache = { day: today, url: 'https://www.bing.com' + img.urlbase + '_UHD.jpg', fallback: 'https://www.bing.com' + img.url, title: img.title, copyright: img.copyright, link: img.copyrightlink }
  return bingCache
}

function extensionIcon(ext) {
  try {
    const icons = ext.manifest.icons || ext.manifest.action?.default_icon || ext.manifest.browser_action?.default_icon || {}
    const p = typeof icons === 'string' ? icons : icons['128'] || icons['48'] || icons['64'] || icons['32'] || Object.values(icons).pop()
    if (!p) return null
    const buf = fs.readFileSync(path.join(ext.path, p))
    return 'data:image/png;base64,' + buf.toString('base64')
  } catch { return null }
}

function listExtensions() {
  return current.ses.extensions.getAllExtensions().map(ext => ({
    id: ext.id, name: chromeImport.localizedName(ext.path, ext.manifest), version: ext.version,
    description: (() => { const d = ext.manifest.description || ''; return /^__MSG_/.test(d) ? chromeImport.localizedName(ext.path, { ...ext.manifest, name: d }) : d })(),
    icon: extensionIcon(ext), mv: ext.manifest.manifest_version,
    options: ext.manifest.options_page || ext.manifest.options_ui?.page ? `chrome-extension://${ext.id}/${ext.manifest.options_page || ext.manifest.options_ui.page}` : null,
  }))
}

async function importChromeExtensions(profileDir, w) {
  const { installExtension } = require('electron-chrome-web-store')
  const list = chromeImport.listExtensions(profileDir)
  const results = []
  const extensionsPath = path.join(current.dir, 'Extensions')
  for (const ext of list) {
    if (current.ses.extensions.getExtension(ext.id)) { results.push({ ...ext, status: 'already installed' }); continue }
    try {
      await installExtension(ext.id, { session: current.ses, extensionsPath })
      results.push({ ...ext, status: 'installed' })
    } catch (e) {
      // Not on the Web Store (or download failed): copy Chrome's local copy instead.
      try {
        const dest = path.join(extensionsPath, ext.id, ext.version + '_0')
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.cpSync(ext.dir, dest, { recursive: true, filter: s => !s.includes(`${path.sep}_metadata`) })
        await current.ses.extensions.loadExtension(dest, { allowFileAccess: true })
        results.push({ ...ext, status: 'copied from Chrome' })
      } catch (e2) { results.push({ ...ext, status: 'failed: ' + (e2.message || e.message) }) }
    }
  }
  const ok = results.filter(r => !r.status.startsWith('failed')).length
  w?.sendUI('toast', `Imported ${ok}/${list.length} Chrome extensions`)
  broadcastPages('extensions-changed')
  return results
}

function claudeInfo() {
  return new Promise(resolve => {
    const p = findClaude()
    if (!p) return resolve({ found: false })
    execFile(p, ['--version'], { timeout: 8000 }, (err, stdout) => {
      execFile(p, ['auth', 'status'], { timeout: 8000 }, (err2, out2) => {
        let auth = null
        try { auth = JSON.parse(out2) } catch { auth = out2 ? { raw: String(out2).trim().slice(0, 300) } : null }
        resolve({ found: true, path: p, version: String(stdout || '').trim(), auth })
      })
    })
  })
}

ipcMain.handle('page:call', async (e, name, ...a) => {
  const url = e.sender.getURL()
  if (!url.startsWith('ember://') || !current) throw new Error('forbidden')
  const reg = tabRegistry.get(e.sender.id)
  const w = reg?.win || focused()
  const store = current.store
  switch (name) {
    case 'newtabData': return {
      settings: store.settings, shortcuts: store.data.shortcuts, topSites: store.topSites(8),
      account: publicAccount(current.account), blockedTotal: store.settings.blockedTotal,
      hasCustomWallpaper: fs.readdirSync(current.dir).some(f => f.startsWith('wallpaper-custom')),
    }
    case 'bing': try { return await bingWallpaper() } catch { return null }
    case 'navigate': return e.sender.loadURL(normalizeInput(a[0]))
    case 'openTab': return void w?.createTab(a[0], { active: a[1] !== false })
    case 'suggest': return suggest(a[0])
    case 'setShortcuts': store.data.shortcuts = a[0].slice(0, 20).map(s => ({ title: String(s.title).slice(0, 60), url: String(s.url) })); store.changed('shortcuts'); return
    case 'getSettings': return store.settings
    case 'setSettings': store.setSettings(pickSettings(a[0])); broadcastSettings(); return store.settings
    case 'pickWallpaper': {
      const r = await dialog.showOpenDialog(w?.win, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'] }] })
      if (r.canceled || !r.filePaths[0]) return false
      for (const f of fs.readdirSync(current.dir)) if (f.startsWith('wallpaper-custom')) fs.rmSync(path.join(current.dir, f))
      const ext = path.extname(r.filePaths[0]).toLowerCase()
      fs.copyFileSync(r.filePaths[0], path.join(current.dir, 'wallpaper-custom' + ext))
      store.setSettings({ wallpaper: { type: 'custom', v: Date.now() } }); broadcastSettings()
      return true
    }
    // bookmarks
    case 'bookmarks': return store.data.bookmarks
    case 'addBookmark': { const n = store.addBookmark(a[0]); broadcastBookmarks(); return n }
    case 'updateBookmark': store.updateBookmark(a[0], a[1]); broadcastBookmarks(); return
    case 'removeBookmark': store.removeBookmark(a[0]); broadcastBookmarks(); return
    case 'moveBookmark': store.moveBookmark(a[0], a[1], a[2]); broadcastBookmarks(); return
    // history
    case 'history': return store.data.history.slice(-3000).reverse()
    case 'removeHistory': return store.removeHistory(a[0])
    case 'clearHistory': return store.clearHistory()
    // chrome import
    case 'chromeProfiles': return chromeImport.listProfiles()
    case 'importChromeBookmarks': {
      const added = store.mergeImportedBookmarks(chromeImport.readBookmarks(a[0] || store.settings.chromeProfile))
      store.setSettings({ chromeProfile: a[0] || store.settings.chromeProfile })
      broadcastBookmarks(); return added
    }
    case 'chromeExtensions': return chromeImport.listExtensions(a[0] || store.settings.chromeProfile)
    case 'importChromeExtensions': return importChromeExtensions(a[0] || store.settings.chromeProfile, w)
    // extensions
    case 'extensions': return listExtensions()
    case 'removeExtension': {
      try { const { uninstallExtension } = require('electron-chrome-web-store'); await uninstallExtension(a[0], { session: current.ses, extensionsPath: path.join(current.dir, 'Extensions') }) }
      catch { current.ses.extensions.removeExtension(a[0]) }
      fs.rmSync(path.join(current.dir, 'Extensions', a[0]), { recursive: true, force: true })
      return listExtensions()
    }
    case 'installExtensionId': {
      const { installExtension } = require('electron-chrome-web-store')
      const id = String(a[0]).match(/[a-p]{32}/)?.[0]
      if (!id) throw new Error('That doesn’t look like a Chrome Web Store link or extension ID.')
      await installExtension(id, { session: current.ses, extensionsPath: path.join(current.dir, 'Extensions') })
      return listExtensions()
    }
    case 'loadUnpacked': {
      const r = await dialog.showOpenDialog(w?.win, { properties: ['openDirectory'], message: 'Choose an unpacked extension folder (contains manifest.json)' })
      if (r.canceled || !r.filePaths[0]) return listExtensions()
      const src = r.filePaths[0]
      if (!fs.existsSync(path.join(src, 'manifest.json'))) throw new Error('No manifest.json in that folder.')
      const dest = path.join(current.dir, 'Extensions', 'unpacked-' + path.basename(src).replace(/[^\w.-]/g, '_'))
      fs.cpSync(src, dest, { recursive: true })
      await current.ses.extensions.loadExtension(dest, { allowFileAccess: true })
      return listExtensions()
    }
    case 'openTabUrl': return void w?.createTab(a[0])
    // account
    case 'account': return { ...publicAccount(current.account), autoLogin: accounts.data.autoLogin === current.account.id, createdAt: current.account.createdAt }
    case 'pickAvatar': return pickAvatar(w?.win)
    case 'removeAvatar': fs.rmSync(accounts.avatarPath(current.account.id), { force: true }); accountChanged(); return
    case 'setAvatarColor': accounts.setColor(current.account.id, a[0]); accountChanged(); return
    case 'avatarColors': return require('./accounts').COLORS
    case 'renameAccount': accounts.rename(current.account.id, a[0]); accountChanged(); return
    case 'changePassword': accounts.changePassword(current.account.id, a[0], a[1]); return true
    case 'setAutoLogin': accounts.setAutoLogin(a[0] ? current.account.id : null); return
    case 'signOut': setTimeout(signOut, 50); return
    case 'deleteAccount': {
      const { response } = await dialog.showMessageBox(w?.win, { type: 'warning', buttons: ['Delete Account', 'Cancel'], defaultId: 1, cancelId: 1, message: `Delete the Ember account “${current.account.name}”?`, detail: 'This permanently removes its bookmarks, history, extensions, cookies and settings from this Mac.' })
      if (response !== 0) return false
      if (!accounts.verify(current.account.id, a[0])) throw new Error('Incorrect password.')
      const id = current.account.id, ses = current.ses
      await signOut()
      await ses.clearStorageData().catch(() => {})
      accounts.remove(id)
      return true
    }
    // privacy
    case 'clearData': {
      const o = a[0] || {}
      if (o.history) store.clearHistory()
      if (o.cache) await current.ses.clearCache()
      if (o.cookies) await current.ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] })
      return true
    }
    case 'claudeInfo': return claudeInfo()
    case 'makeDefault': app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https'); return app.isDefaultProtocolClient('https')
    case 'isDefault': return app.isDefaultProtocolClient('https')
    case 'about': return { version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, userData: app.getPath('userData') }
  }
  throw new Error('Unknown call ' + name)
})

// ------------------------------------------------------------------ app menu
function buildMenu() {
  const W = () => focused()
  const T = () => focused()?.activeTab
  const signedIn = !!current
  const template = [
    { label: 'Ember', submenu: [
      { role: 'about' },
      { type: 'separator' },
      { label: 'Settings…', accelerator: 'Cmd+,', enabled: signedIn, click: () => W()?.createTab('ember://settings/') },
      { label: 'Sign Out', enabled: signedIn, click: () => signOut() },
      { type: 'separator' },
      { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'File', submenu: [
      { label: 'New Tab', accelerator: 'Cmd+T', enabled: signedIn, click: () => W() ? W().createTab() : openWindow() },
      { label: 'New Window', accelerator: 'Cmd+N', enabled: signedIn, click: () => openWindow() },
      { label: 'Reopen Closed Tab', accelerator: 'Cmd+Shift+T', enabled: signedIn, click: () => W()?.reopenClosedTab() },
      { label: 'Open Location…', accelerator: 'Cmd+L', enabled: signedIn, click: () => W()?.sendUI('focus-omnibox') },
      { type: 'separator' },
      { label: 'Close Tab', accelerator: 'Cmd+W', click: () => { const w = W(); if (w?.activeTab) w.closeTab(w.activeTab.id); else BrowserWindow.getFocusedWindow()?.close() } },
      { label: 'Close Window', accelerator: 'Cmd+Shift+W', click: () => W()?.win.close() },
      { type: 'separator' },
      { label: 'Print…', accelerator: 'Cmd+P', click: () => T()?.wc.print() },
    ] },
    { label: 'Edit', submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' },
      { type: 'separator' },
      { label: 'Find…', accelerator: 'Cmd+F', click: () => W()?.sendUI('find-open') },
      { label: 'Find Next', accelerator: 'Cmd+G', click: () => W()?.sendUI('find-next', 1) },
      { label: 'Find Previous', accelerator: 'Cmd+Shift+G', click: () => W()?.sendUI('find-next', -1) },
    ] },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'Cmd+R', click: () => T()?.wc.reload() },
      { label: 'Hard Reload', accelerator: 'Cmd+Shift+R', click: () => T()?.wc.reloadIgnoringCache() },
      { type: 'separator' },
      { label: 'Toggle Sidebar', accelerator: 'Cmd+Shift+S', click: () => W()?.sendUI('toggle', 'sidebar') },
      { label: 'Toggle Bookmarks Bar', accelerator: 'Cmd+Shift+B', click: () => W()?.sendUI('toggle', 'bookmarks') },
      { label: 'Toggle Claude Panel', accelerator: 'Cmd+Shift+.', click: () => W()?.sendUI('toggle', 'ai') },
      { label: 'Ask Claude…', accelerator: 'Cmd+J', click: () => W()?.sendUI('ai:quick', 'focus') },
      { label: 'Summarize Page', accelerator: 'Cmd+Shift+U', click: () => W()?.sendUI('ai:quick', 'summarize') },
      { type: 'separator' },
      { label: 'Zoom In', accelerator: 'Cmd+=', click: () => W()?.zoom(1) },
      { label: 'Zoom In ', accelerator: 'Cmd+Plus', visible: false, click: () => W()?.zoom(1) },
      { label: 'Zoom Out', accelerator: 'Cmd+-', click: () => W()?.zoom(-1) },
      { label: 'Actual Size', accelerator: 'Cmd+0', click: () => W()?.zoom(0) },
      { type: 'separator' },
      { label: 'Developer Tools', accelerator: 'Cmd+Alt+I', click: () => T()?.wc.toggleDevTools() },
      { label: 'Browser UI Developer Tools', click: () => W()?.ui.webContents.openDevTools({ mode: 'detach' }) },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ] },
    { label: 'History', submenu: [
      { label: 'Back', accelerator: 'Cmd+[', click: () => T()?.wc.navigationHistory.goBack() },
      { label: 'Forward', accelerator: 'Cmd+]', click: () => T()?.wc.navigationHistory.goForward() },
      { label: 'Back ', accelerator: 'Cmd+Left', visible: false, click: () => T()?.wc.navigationHistory.goBack() },
      { label: 'Home', accelerator: 'Cmd+Shift+H', click: () => T()?.wc.loadURL(NEW_TAB) },
      { type: 'separator' },
      { label: 'Show All History', accelerator: 'Cmd+Y', enabled: signedIn, click: () => W()?.createTab('ember://history/') },
    ] },
    { label: 'Bookmarks', submenu: [
      { label: 'Bookmark This Page', accelerator: 'Cmd+D', click: () => W()?.toggleBookmark() },
      { label: 'Bookmark Manager', accelerator: 'Cmd+Alt+B', enabled: signedIn, click: () => W()?.createTab('ember://bookmarks/') },
      { label: 'Import from Google Chrome…', enabled: signedIn, click: () => W()?.createTab('ember://settings/#import') },
    ] },
    { label: 'Tab', submenu: [
      { label: 'Next Tab', accelerator: 'Cmd+Alt+Right', click: () => W()?.cycleTab(1) },
      { label: 'Previous Tab', accelerator: 'Cmd+Alt+Left', click: () => W()?.cycleTab(-1) },
      { label: 'Next Tab ', accelerator: 'Ctrl+Tab', visible: false, click: () => W()?.cycleTab(1) },
      { label: 'Previous Tab ', accelerator: 'Ctrl+Shift+Tab', visible: false, click: () => W()?.cycleTab(-1) },
      { label: 'Next Tab  ', accelerator: 'Cmd+Shift+]', visible: false, click: () => W()?.cycleTab(1) },
      { label: 'Previous Tab  ', accelerator: 'Cmd+Shift+[', visible: false, click: () => W()?.cycleTab(-1) },
      { type: 'separator' },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({ label: n === 9 ? 'Last Tab' : `Tab ${n}`, accelerator: `Cmd+${n}`, click: () => W()?.selectIndex(n) })),
      { type: 'separator' },
      { label: 'Pin / Unpin Tab', click: () => { const w = W(); if (w?.activeTab) w.togglePin(w.activeTab.id) } },
      { label: 'Duplicate Tab', click: () => { const w = W(); if (w?.activeTab) w.createTab(w.activeTab.wc.getURL()) } },
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      { label: 'Keyboard Shortcuts', click: () => W()?.createTab('ember://settings/#shortcuts') },
    ] },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ------------------------------------------------------------------ lifecycle
app.on('open-url', (e, url) => {
  e.preventDefault()
  const w = focused()
  if (w) { w.createTab(url); w.win.focus() } else pendingUrls.push(url)
})

app.on('second-instance', (_e, argv) => {
  const url = argv.find(a => /^https?:/.test(a))
  const w = focused()
  if (w) { if (url) w.createTab(url); w.win.focus() } else if (loginWin) loginWin.focus()
})

app.on('activate', () => {
  if (current && windows.size === 0) openWindow()
  else if (!current) showLogin()
})

app.on('window-all-closed', () => { /* stay alive on macOS like other browsers */ if (process.env.EMBER_SELFTEST) app.quit() })

app.on('before-quit', () => {
  if (current) {
    const w = focused()
    if (w && windows.size >= 1) w.saveSession()
    current.store.flush()
  }
})

app.whenReady().then(async () => {
  accounts = new Accounts(app.getPath('userData'))
  ai = new AIController({ getWindow: id => [...windows].find(w => w.id === id), workDir: path.join(app.getPath('userData'), 'claude-workspace') })
  await ai.start()
  buildMenu()

  if (process.env.EMBER_SELFTEST) return require('./selftest').run({ accounts, startSession, windows, focused, ai, get current() { return current } })

  const auto = accounts.data.autoLogin && accounts.get(accounts.data.autoLogin)
  if (auto) await startSession(auto)
  else showLogin()
})
