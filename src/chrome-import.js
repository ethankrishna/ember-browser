// Reads Google Chrome's local profile data (bookmarks, extensions) on this Mac.
const fs = require('fs')
const path = require('path')
const os = require('os')

const CHROME_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome')

// Chrome's built-in component extensions that aren't real user extensions.
const SKIP_IDS = new Set([
  'nmmhkkegccagdldgiimedpiccmgmieda', // Chrome Web Store Payments
  'pkedcjkdefgpdelpbcmbmeomcjbeemfm', // Chrome Media Router
  'mhjfbmdgcfjbbpaeojofohoefgiehjai', // Chrome PDF Viewer
  'aapocclcgogkmnckokdopfmhonfmgoek', // Slides (legacy app)
  'aohghmighlieiainnegkcijnfilokake', // Docs (legacy app)
  'apdfllckaahabafndbhieahigkjlhalf', // Drive (legacy app)
  'blpcfgokakmgnkcojhhkbfbldkacnbeo', // YouTube (legacy app)
  'felcaaldnbdncclmgdcncolpebgiejap', // Sheets (legacy app)
  'pjkljhegncpnkpknbcohdijeoejaedia', // Gmail (legacy app)
])

function listProfiles() {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(CHROME_DIR, 'Local State'), 'utf8'))
    const cache = state.profile?.info_cache || {}
    return Object.entries(cache).map(([dir, info]) => ({
      dir,
      name: info.name || dir,
      email: info.user_name || '',
    })).filter(p => fs.existsSync(path.join(CHROME_DIR, p.dir)))
  } catch {
    return fs.existsSync(path.join(CHROME_DIR, 'Default')) ? [{ dir: 'Default', name: 'Default', email: '' }] : []
  }
}

function convertNode(n) {
  if (n.type === 'folder') return { type: 'folder', title: n.name, children: (n.children || []).map(convertNode) }
  // Chrome stores date_added as microseconds since 1601-01-01.
  const added = n.date_added ? Math.round(Number(n.date_added) / 1000 - 11644473600000) : Date.now()
  return { type: 'url', title: n.name, url: n.url, added }
}

// Chrome keeps local bookmarks in "Bookmarks" and, for profiles signed in to a
// Google account (newer Chrome), account bookmarks in "AccountBookmarks".
function readBookmarks(profileDir = 'Default') {
  const out = { bar: [], other: [] }
  let found = false
  for (const name of ['Bookmarks', 'AccountBookmarks']) {
    const file = path.join(CHROME_DIR, profileDir, name)
    if (!fs.existsSync(file)) continue
    found = true
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    out.bar.push(...(data.roots.bookmark_bar?.children || []).map(convertNode))
    out.other.push(...[...(data.roots.other?.children || []), ...(data.roots.synced?.children || [])].map(convertNode))
  }
  if (!found) throw new Error(`No bookmarks found for Chrome profile "${profileDir}"`)
  return out
}

function bookmarksFile(profileDir = 'Default') {
  return path.join(CHROME_DIR, profileDir, 'Bookmarks')
}

function localizedName(extDir, manifest) {
  const name = manifest.name || ''
  const m = name.match(/^__MSG_(.+)__$/)
  if (!m) return name
  const key = m[1].toLowerCase()
  const locales = [manifest.default_locale, 'en', 'en_US'].filter(Boolean)
  for (const loc of locales) {
    try {
      const msgs = JSON.parse(fs.readFileSync(path.join(extDir, '_locales', loc, 'messages.json'), 'utf8'))
      for (const [k, v] of Object.entries(msgs)) if (k.toLowerCase() === key) return v.message
    } catch {}
  }
  return name
}

function listExtensions(profileDir = 'Default') {
  const root = path.join(CHROME_DIR, profileDir, 'Extensions')
  let ids = []
  try { ids = fs.readdirSync(root) } catch { return [] }
  const out = []
  for (const id of ids) {
    if (SKIP_IDS.has(id) || id.startsWith('.')) continue
    try {
      const versions = fs.readdirSync(path.join(root, id)).filter(v => !v.startsWith('.'))
      versions.sort()
      const dir = path.join(root, id, versions[versions.length - 1])
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
      if (manifest.app) continue // legacy Chrome apps
      out.push({ id, dir, name: localizedName(dir, manifest), version: manifest.version, mv: manifest.manifest_version })
    } catch {}
  }
  return out
}

module.exports = { CHROME_DIR, listProfiles, readBookmarks, bookmarksFile, listExtensions, localizedName }
