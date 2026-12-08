/* global call, $, $$, esc, fav, WALLPAPERS, wallpaperCss, toast */
let D = null
let bing = null

const GOOGLE_APPS = [
  ['Account', 'https://myaccount.google.com/'], ['Search', 'https://www.google.com/'], ['Maps', 'https://maps.google.com/'],
  ['YouTube', 'https://www.youtube.com/'], ['Gmail', 'https://mail.google.com/'], ['Meet', 'https://meet.google.com/'],
  ['Chat', 'https://chat.google.com/'], ['Contacts', 'https://contacts.google.com/'], ['Drive', 'https://drive.google.com/'],
  ['Calendar', 'https://calendar.google.com/'], ['Translate', 'https://translate.google.com/'], ['Photos', 'https://photos.google.com/'],
  ['Docs', 'https://docs.google.com/document/'], ['Sheets', 'https://docs.google.com/spreadsheets/'], ['Slides', 'https://docs.google.com/presentation/'],
  ['Keep', 'https://keep.google.com/'], ['News', 'https://news.google.com/'], ['Gemini', 'https://gemini.google.com/'],
  ['Classroom', 'https://classroom.google.com/'], ['Forms', 'https://docs.google.com/forms/'], ['Play', 'https://play.google.com/'],
]
const APP_ICON_DOMAIN = { Docs: 'docs.google.com/document', Sheets: 'sheets.google.com', Slides: 'slides.google.com', Forms: 'forms.google.com' }

async function init() {
  D = await call('newtabData')
  const a = D.account
  const av = $('#avatar')
  paintAvatar(av, a)
  av.title = `${a.name} (@${a.username})`
  await applyWallpaper()
  renderStats(); renderShortcuts(); renderApps(); renderDrawer(); tick()
  setInterval(tick, 1000 * 15)
  $('#q').focus()
}

async function applyWallpaper() {
  let w = D.settings.wallpaper
  if (!w || (w.type === 'preset' && !WALLPAPERS[w.id])) w = D.settings.wallpaper = { type: 'bing' } // old gradient presets
  if (w?.type === 'bing' && !bing) bing = await call('bing')
  const wall = $('#wall')
  const css = wallpaperCss(w, bing)
  const m = css.match(/url\("([^"]+)"\)/)
  const show = () => { wall.style.background = css; wall.classList.remove('loading') }
  if (m) { const img = new Image(); img.onload = show; img.onerror = show; img.src = m[1] } else show()
  const credit = $('#credit')
  if (w?.type === 'bing' && bing) credit.innerHTML = `<b>${esc(bing.title)}</b><br>${esc(bing.copyright)}`
  else credit.textContent = ''
}

function tick() {
  const now = new Date()
  const show = D.settings.ntpClock !== false
  $('#clock').hidden = !show
  $('#clock').textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M/i, '')
  const h = now.getHours()
  const part = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  $('#greet').textContent = `${part}, ${D.account.name.split(' ')[0]}`
}

function renderStats() {
  const el = $('#stats')
  if (D.settings.showStats === false) { el.innerHTML = ''; return }
  const n = D.blockedTotal || 0
  const secs = n * 0.05 // rough: ~50ms saved per blocked request
  const saved = secs < 60 ? `${Math.round(secs)}s` : secs < 3600 ? `${Math.round(secs / 60)}m` : `${(secs / 3600).toFixed(1)}h`
  el.innerHTML = `<div class="stat"><b class="o">${n.toLocaleString()}</b><span>Trackers & ads blocked</span></div><div class="stat"><b>${saved}</b><span>Time saved</span></div>`
}

// ---------------- search ----------------
let sugs = [], sel = -1, req = 0
const q = $('#q')
q.addEventListener('input', async () => {
  const id = ++req
  const v = q.value
  if (!v.trim()) return hideSugs()
  const r = await call('suggest', v)
  if (id !== req) return
  sugs = (r || []).filter(s => s.kind !== 'ai')
  sel = -1
  renderSugs()
})
q.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!sugs.length) return
    e.preventDefault()
    const n = sugs.length + 1 // includes "what I typed" (-1)
    sel = ((sel + 1 + (e.key === 'ArrowDown' ? 1 : -1) + n) % n) - 1
    renderSugs()
    if (sel >= 0) q.value = sugs[sel].kind === 'search' ? sugs[sel].text : sugs[sel].url
  } else if (e.key === 'Enter') {
    const v = q.value.trim()
    if (v) call('navigate', sel >= 0 ? sugs[sel].url : v)
  } else if (e.key === 'Escape') hideSugs()
})
q.addEventListener('blur', () => setTimeout(hideSugs, 150))
function renderSugs() {
  const box = $('#sugs')
  if (!sugs.length) return hideSugs()
  box.innerHTML = sugs.map((s, i) => `<div class="sug ${i === sel ? 'sel' : ''}" data-i="${i}">
    ${s.kind === 'search' ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>' : `<img src="${fav(s.url)}" width="18" height="18">`}
    <span>${esc(s.kind === 'url' ? s.url : s.text)}</span>${s.kind === 'history' || s.kind === 'bookmark' ? `<span class="u">— ${esc(s.url)}</span>` : ''}</div>`).join('')
  box.hidden = false
  $('#sbox').classList.add('open')
  box.querySelectorAll('.sug').forEach(r => r.addEventListener('mousedown', e => { e.preventDefault(); call('navigate', sugs[+r.dataset.i].url) }))
}
function hideSugs() { $('#sugs').hidden = true; $('#sbox').classList.remove('open'); sugs = [] }

// ---------------- shortcuts ----------------
function renderShortcuts() {
  const box = $('#shortcuts')
  box.hidden = D.settings.ntpShortcuts === false
  box.innerHTML = ''
  D.shortcuts.forEach((s, i) => {
    const a = document.createElement('a')
    a.className = 'sc'
    a.href = s.url
    a.title = s.url
    a.innerHTML = `<div class="ico"><img src="${fav(s.url, 64)}"></div><div class="lbl">${esc(s.title)}</div><button class="more" title="Edit shortcut">⋮</button>`
    a.querySelector('.more').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); editShortcut(i) })
    box.appendChild(a)
  })
  if (D.shortcuts.length < 12) {
    const add = document.createElement('a')
    add.className = 'sc add'
    add.href = '#'
    add.innerHTML = '<div class="ico">+</div><div class="lbl">Add shortcut</div>'
    add.addEventListener('click', e => { e.preventDefault(); editShortcut(-1) })
    box.appendChild(add)
  }
}

function editShortcut(i) {
  const s = i >= 0 ? D.shortcuts[i] : { title: '', url: '' }
  const bg = document.createElement('div')
  bg.className = 'modal-bg'
  bg.innerHTML = `<div class="modal fade-in"><h3>${i >= 0 ? 'Edit shortcut' : 'Add shortcut'}</h3>
    <label>Name</label><input class="field" id="m-title" value="${esc(s.title)}">
    <label>URL</label><input class="field" id="m-url" value="${esc(s.url)}" placeholder="https://">
    <div class="acts">${i >= 0 ? '<button class="btn danger" id="m-del" style="margin-right:auto">Remove</button>' : ''}<button class="btn" id="m-cancel">Cancel</button><button class="btn primary" id="m-save">Done</button></div></div>`
  document.body.appendChild(bg)
  bg.querySelector('#m-title').focus()
  const close = () => bg.remove()
  bg.addEventListener('mousedown', e => { if (e.target === bg) close() })
  bg.querySelector('#m-cancel').onclick = close
  bg.querySelector('#m-del')?.addEventListener('click', async () => { D.shortcuts.splice(i, 1); await call('setShortcuts', D.shortcuts); renderShortcuts(); close() })
  bg.querySelector('#m-save').onclick = async () => {
    let url = bg.querySelector('#m-url').value.trim()
    if (!url) return
    if (!/^[a-z]+:/i.test(url)) url = 'https://' + url
    let title = bg.querySelector('#m-title').value.trim()
    if (!title) { try { title = new URL(url).hostname.replace(/^www\./, '') } catch { title = url } }
    if (i >= 0) D.shortcuts[i] = { title, url }; else D.shortcuts.push({ title, url })
    await call('setShortcuts', D.shortcuts)
    renderShortcuts(); close()
  }
  bg.addEventListener('keydown', e => { if (e.key === 'Enter') bg.querySelector('#m-save').click(); if (e.key === 'Escape') close() })
}

// ---------------- Google apps ----------------
function renderApps() {
  const box = $('#apps')
  box.innerHTML = GOOGLE_APPS.map(([name, url]) => {
    const d = APP_ICON_DOMAIN[name] ? 'https://' + APP_ICON_DOMAIN[name] : url
    return `<a class="app" href="${url}"><img src="${fav(d, 64)}"><span>${name}</span></a>`
  }).join('')
}
$('#apps-btn').addEventListener('click', e => { e.stopPropagation(); $('#apps').hidden = !$('#apps').hidden })
document.addEventListener('click', e => { if (!e.target.closest('#apps')) $('#apps').hidden = true })

// ---------------- customize drawer ----------------
function renderDrawer() {
  const box = $('#wps')
  const w = D.settings.wallpaper || {}
  const items = [
    ...Object.entries(WALLPAPERS).map(([id, p]) => ({ key: 'preset:' + id, name: p.name, css: p.css, val: { type: 'preset', id } })),
    { key: 'bing', name: 'Photo of the day', css: bing ? `url("${bing.fallback}")` : '#334155', val: { type: 'bing' } },
  ]
  if (D.hasCustomWallpaper) items.push({ key: 'custom', name: 'Your image', css: `url("ember://wallpaper/custom?v=${w.v || 0}")`, val: { type: 'custom', v: w.v || Date.now() } })
  const curKey = w.type === 'preset' ? 'preset:' + w.id : w.type
  box.innerHTML = items.map(it => `<button class="wp ${it.key === curKey ? 'on' : ''}" data-k="${it.key}" style='background:${it.css.replace(/'/g, '&#39;')}; background-size: cover;'><span>${esc(it.name)}</span></button>`).join('')
  box.querySelectorAll('.wp').forEach(b => b.onclick = async () => {
    const it = items.find(x => x.key === b.dataset.k)
    D.settings = await call('setSettings', { wallpaper: it.val })
    await applyWallpaper(); renderDrawer()
  })
  const tg = (id, key) => {
    const b = $(id)
    b.classList.toggle('on', D.settings[key] !== false)
    b.onclick = async () => { D.settings = await call('setSettings', { [key]: D.settings[key] === false }); renderDrawer(); renderStats(); renderShortcuts(); tick() }
  }
  tg('#tg-stats', 'showStats'); tg('#tg-shortcuts', 'ntpShortcuts'); tg('#tg-clock', 'ntpClock')
}
$('#custom-btn').onclick = async () => {
  if (!bing) { bing = await call('bing'); renderDrawer() }
  $('#drawer').classList.add('open')
}
$('#drawer-close').onclick = () => $('#drawer').classList.remove('open')
$('#wp-upload').onclick = async () => {
  if (await call('pickWallpaper')) { D = await call('newtabData'); await applyWallpaper(); renderDrawer(); toast('Wallpaper updated') }
}

window.ember.on('account-changed', a => { D.account = a; paintAvatar($('#avatar'), a) })
window.ember.on('settings-changed', async () => { D = await call('newtabData'); await applyWallpaper(); renderStats(); renderShortcuts(); renderDrawer(); tick() })
init()
