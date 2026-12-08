// Local Ember accounts: each account has its own password, browsing session,
// cookies, extensions, bookmarks, history and wallpaper.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const COLORS = ['#fb542b', '#e8418b', '#7b61ff', '#2f80ed', '#14b8a6', '#22c55e', '#f59e0b', '#64748b']

class Accounts {
  constructor(userData) {
    this.root = userData
    this.file = path.join(userData, 'accounts.json')
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { this.data = { accounts: [], autoLogin: null } }
  }

  save() {
    fs.mkdirSync(this.root, { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 })
  }

  list() {
    return this.data.accounts.map(({ id, name, username, color, createdAt }) => ({ id, name, username, color, createdAt, avatar: this.avatarDataUrl(id) }))
  }

  get(id) { return this.data.accounts.find(a => a.id === id) }

  dirFor(id) { return path.join(this.root, 'accounts', id) }

  partitionFor(id) { return `persist:ember-${id}` }

  hash(password, salt) {
    return crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex')
  }

  create({ name, username, password }) {
    name = String(name || '').trim()
    username = String(username || '').trim().toLowerCase()
    if (!name) throw new Error('Please enter your name.')
    if (!/^[a-z0-9._@+-]{3,64}$/.test(username)) throw new Error('Username must be 3–64 characters (letters, numbers, . _ @ + -).')
    if (!password || password.length < 6) throw new Error('Password must be at least 6 characters.')
    if (this.data.accounts.some(a => a.username === username)) throw new Error('That username is already taken on this Mac.')
    const salt = crypto.randomBytes(16).toString('hex')
    const acct = {
      id: crypto.randomBytes(8).toString('hex'),
      name, username, salt,
      hash: this.hash(password, salt),
      color: COLORS[this.data.accounts.length % COLORS.length],
      createdAt: Date.now(),
    }
    this.data.accounts.push(acct)
    this.save()
    fs.mkdirSync(this.dirFor(acct.id), { recursive: true })
    return acct
  }

  verify(id, password) {
    const a = this.get(id)
    if (!a) return false
    const h = Buffer.from(this.hash(password || '', a.salt), 'hex')
    return crypto.timingSafeEqual(h, Buffer.from(a.hash, 'hex'))
  }

  changePassword(id, oldPw, newPw) {
    if (!this.verify(id, oldPw)) throw new Error('Current password is incorrect.')
    if (!newPw || newPw.length < 6) throw new Error('New password must be at least 6 characters.')
    const a = this.get(id)
    a.salt = crypto.randomBytes(16).toString('hex')
    a.hash = this.hash(newPw, a.salt)
    this.save()
  }

  rename(id, name) {
    const a = this.get(id)
    if (a && name.trim()) { a.name = name.trim(); this.save() }
  }

  avatarPath(id) { return path.join(this.dirFor(id), 'avatar.png') }

  avatarDataUrl(id) {
    try { return 'data:image/png;base64,' + fs.readFileSync(this.avatarPath(id)).toString('base64') } catch { return null }
  }

  setColor(id, color) {
    const a = this.get(id)
    if (a && /^#[0-9a-f]{6}$/i.test(color)) { a.color = color; this.save() }
  }

  setAutoLogin(id) { this.data.autoLogin = id || null; this.save() }

  remove(id) {
    this.data.accounts = this.data.accounts.filter(a => a.id !== id)
    if (this.data.autoLogin === id) this.data.autoLogin = null
    this.save()
    fs.rmSync(this.dirFor(id), { recursive: true, force: true })
  }
}

module.exports = { Accounts, COLORS }
