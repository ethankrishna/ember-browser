// Per-account persistent data: settings, bookmarks, history, shortcuts.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const DEFAULT_SETTINGS = {
  wallpaper: { type: 'bing' },
  showBookmarksBar: true,
  sidebarPinned: true,
  aiPanelOpen: false,
  aiModel: 'default',
  aiPermission: 'full', // 'full' | 'ask'
  aiIncludePage: true,
  shieldsEnabled: true,
  shieldsDisabledHosts: [],
  chromeProfile: 'Default',
  blockedTotal: 0,
  showStats: true,
  restoreTabs: true,
}

const DEFAULT_SHORTCUTS = [
  { title: 'Gmail', url: 'https://mail.google.com/' },
  { title: 'YouTube', url: 'https://www.youtube.com/' },
  { title: 'Drive', url: 'https://drive.google.com/' },
  { title: 'Calendar', url: 'https://calendar.google.com/' },
  { title: 'Docs', url: 'https://docs.google.com/' },
  { title: 'Claude', url: 'https://claude.ai/' },
  { title: 'Maps', url: 'https://maps.google.com/' },
  { title: 'News', url: 'https://news.google.com/' },
]

const uid = () => crypto.randomBytes(6).toString('hex')

class ProfileStore {
  constructor(dir) {
    this.dir = dir
    fs.mkdirSync(dir, { recursive: true })
    this.file = path.join(dir, 'profile.json')
    let data = {}
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch {}
    this.data = {
      settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
      bookmarks: data.bookmarks || { bar: [], other: [] },
      history: data.history || [],
      shortcuts: data.shortcuts || DEFAULT_SHORTCUTS.slice(),
      session: data.session || [],
      closedTabs: data.closedTabs || [],
    }
    this.listeners = new Set()
    this._timer = null
  }

  get settings() { return this.data.settings }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }

  changed(kind) {
    for (const fn of this.listeners) { try { fn(kind) } catch (e) { console.error(e) } }
    this.save()
  }

  save() {
    clearTimeout(this._timer)
    this._timer = setTimeout(() => this.flush(), 400)
  }

  flush() {
    clearTimeout(this._timer)
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(this.data))
    fs.renameSync(tmp, this.file)
  }

  setSettings(patch) {
    Object.assign(this.data.settings, patch)
    this.changed('settings')
  }

  // ---------- bookmarks ----------
  *walk(nodes = [...this.data.bookmarks.bar, ...this.data.bookmarks.other]) {
    for (const n of nodes) {
      yield n
      if (n.children) yield* this.walk(n.children)
    }
  }

  findBookmarkByUrl(url) {
    for (const n of this.walk()) if (n.url === url) return n
    return null
  }

  _findParent(id, list = null, rootKey = null) {
    const roots = list ? [[list, rootKey]] : [[this.data.bookmarks.bar, 'bar'], [this.data.bookmarks.other, 'other']]
    for (const [arr] of roots) {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].id === id) return { arr, index: i }
        if (arr[i].children) {
          const r = this._findParent(id, arr[i].children)
          if (r) return r
        }
      }
    }
    return null
  }

  _folder(folderId) {
    if (!folderId || folderId === 'bar') return this.data.bookmarks.bar
    if (folderId === 'other') return this.data.bookmarks.other
    for (const n of this.walk()) if (n.id === folderId && n.children) return n.children
    return this.data.bookmarks.bar
  }

  addBookmark({ title, url, folderId, type }) {
    const node = type === 'folder'
      ? { id: uid(), type: 'folder', title: title || 'New folder', children: [] }
      : { id: uid(), type: 'url', title: title || url, url, added: Date.now() }
    this._folder(folderId).push(node)
    this.changed('bookmarks')
    return node
  }

  updateBookmark(id, patch) {
    for (const n of this.walk()) {
      if (n.id === id) {
        if (patch.title != null) n.title = patch.title
        if (patch.url != null && n.type === 'url') n.url = patch.url
        this.changed('bookmarks')
        return n
      }
    }
  }

  removeBookmark(id) {
    const r = this._findParent(id)
    if (r) { r.arr.splice(r.index, 1); this.changed('bookmarks') }
  }

  moveBookmark(id, folderId, index) {
    const r = this._findParent(id)
    if (!r) return
    const [node] = r.arr.splice(r.index, 1)
    const target = this._folder(folderId)
    target.splice(index == null ? target.length : Math.min(index, target.length), 0, node)
    this.changed('bookmarks')
  }

  mergeImportedBookmarks(imported) {
    // imported: { bar: [...], other: [...] } — add anything whose URL we don't already have.
    const have = new Set([...this.walk()].filter(n => n.url).map(n => n.url))
    let added = 0
    const mergeInto = (target, nodes) => {
      for (const n of nodes) {
        if (n.type === 'folder') {
          let existing = target.find(t => t.type === 'folder' && t.title === n.title)
          if (!existing) { existing = { id: uid(), type: 'folder', title: n.title, children: [] }; target.push(existing) }
          mergeInto(existing.children, n.children || [])
        } else if (n.url && !have.has(n.url)) {
          target.push({ id: uid(), type: 'url', title: n.title, url: n.url, added: n.added || Date.now() })
          have.add(n.url)
          added++
        }
      }
    }
    mergeInto(this.data.bookmarks.bar, imported.bar || [])
    mergeInto(this.data.bookmarks.other, imported.other || [])
    this.changed('bookmarks')
    return added
  }

  searchBookmarks(q, limit = 8) {
    q = q.toLowerCase()
    const out = []
    for (const n of this.walk()) {
      if (n.url && ((n.title || '').toLowerCase().includes(q) || n.url.toLowerCase().includes(q))) {
        out.push(n)
        if (out.length >= limit) break
      }
    }
    return out
  }

  // ---------- history ----------
  addHistory(url, title) {
    if (!/^https?:/.test(url)) return
    const h = this.data.history
    const last = h[h.length - 1]
    if (last && last.url === url) { last.title = title || last.title; last.time = Date.now(); this.save(); return }
    h.push({ url, title: title || url, time: Date.now() })
    if (h.length > 10000) h.splice(0, h.length - 10000)
    this.save()
  }

  updateHistoryTitle(url, title) {
    const h = this.data.history
    for (let i = h.length - 1; i >= Math.max(0, h.length - 20); i--) {
      if (h[i].url === url) { h[i].title = title; this.save(); return }
    }
  }

  searchHistory(q, limit = 8) {
    q = q.toLowerCase()
    const seen = new Set()
    const out = []
    const h = this.data.history
    for (let i = h.length - 1; i >= 0 && out.length < limit; i--) {
      const e = h[i]
      if (seen.has(e.url)) continue
      if (!q || e.url.toLowerCase().includes(q) || (e.title || '').toLowerCase().includes(q)) {
        seen.add(e.url)
        out.push(e)
      }
    }
    return out
  }

  topSites(limit = 8) {
    const counts = new Map()
    for (const e of this.data.history.slice(-3000)) {
      try {
        const u = new URL(e.url)
        const key = u.origin
        const c = counts.get(key) || { url: u.origin + '/', title: e.title, n: 0 }
        c.n++
        counts.set(key, c)
      } catch {}
    }
    return [...counts.values()].sort((a, b) => b.n - a.n).slice(0, limit)
  }

  removeHistory(time) {
    this.data.history = this.data.history.filter(e => e.time !== time)
    this.changed('history')
  }

  clearHistory() {
    this.data.history = []
    this.changed('history')
  }
}

module.exports = { ProfileStore, DEFAULT_SETTINGS }
