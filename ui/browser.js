/* global icon, renderMarkdown, ember */
const $ = s => document.querySelector(s)
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e }
const escapeHtml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

let S = { tabs: [], activeId: null }
let settings = {}
let account = null
let bookmarks = { bar: [], other: [] }
let downloads = []
const active = () => S.tabs.find(t => t.id === S.activeId)

// ------------------------------------------------------------ static icons
$('#btn-sidebar').innerHTML = icon('sidebar', 17)
$('#btn-back').innerHTML = icon('back', 18)
$('#btn-forward').innerHTML = icon('forward', 18)
$('#btn-reload').innerHTML = icon('reload', 16)
$('#btn-star').innerHTML = icon('star', 15)
$('#btn-shields').insertAdjacentHTML('afterbegin', icon('shield', 18))
$('#btn-downloads').insertAdjacentHTML('afterbegin', icon('download', 16))
$('#btn-menu').innerHTML = icon('menu', 17)
$('#new-tab .plus').innerHTML = icon('plus', 16)
$('#sf-bookmarks').innerHTML = icon('bookmark', 16)
$('#sf-history').innerHTML = icon('history', 16)
$('#sf-ext').innerHTML = icon('puzzle', 16)
$('#sf-settings').innerHTML = icon('settings', 16)
$('#sf-collapse').innerHTML = icon('sidebar', 16)
$('#ai-new').innerHTML = icon('newchat', 15)
$('#ai-close').innerHTML = icon('close', 15)
$('#ai-send').innerHTML = icon('send', 16)
$('#ai-pagectx .ic-wrap').innerHTML = icon('page', 12)
$('#find-prev').innerHTML = icon('up', 15)
$('#find-next').innerHTML = icon('down', 15)
$('#find-close').innerHTML = icon('close', 14)
$('.crash-ic').innerHTML = icon('crash', 40)

// ------------------------------------------------------------ layout -> main
function reportInsets() {
  const r = $('#content').getBoundingClientRect()
  ember.cmd('insets', { left: r.left, top: r.top, right: innerWidth - r.right, bottom: innerHeight - r.bottom })
}
new ResizeObserver(reportInsets).observe($('#content'))
addEventListener('resize', reportInsets)
// keep the web view glued to the placeholder during CSS transitions
let rafUntil = 0
function trackLayout(ms = 300) {
  const start = !rafUntil || performance.now() > rafUntil
  rafUntil = performance.now() + ms
  if (!start) return
  const step = () => { reportInsets(); if (performance.now() < rafUntil) requestAnimationFrame(step); else rafUntil = 0 }
  requestAnimationFrame(step)
}

// ------------------------------------------------------------ overlay management
let overlayOwners = new Set()
function overlay(owner, on) {
  const had = overlayOwners.size > 0
  on ? overlayOwners.add(owner) : overlayOwners.delete(owner)
  const has = overlayOwners.size > 0
  $('#backdrop').hidden = !has || (overlayOwners.size === 1 && overlayOwners.has('peek'))
  if (had !== has) ember.cmd('overlay', has)
}
function closePops() {
  hideOmniPop(); hidePop('#shield-pop', 'shields'); hidePop('#dl-pop', 'downloads')
}
$('#backdrop').addEventListener('mousedown', () => { closePops(); if (document.activeElement === omni) omni.blur() })
function hidePop(sel, owner) { $(sel).hidden = true; overlay(owner, false) }
function placeUnder(pop, anchor, width, alignRight = true) {
  const r = anchor.getBoundingClientRect()
  pop.style.width = width + 'px'
  pop.style.top = (r.bottom + 6) + 'px'
  let left = alignRight ? r.right - width : r.left
  left = Math.max(8, Math.min(left, innerWidth - width - 8))
  pop.style.left = left + 'px'
}

// ------------------------------------------------------------ favicon helper
function favHtml(t) {
  if (t.crashed) return icon('crash', 15)
  if (t.loading && !t.internal) return '<div class="spinner"></div>'
  if (t.internal) return `<div class="fav-fallback fav-ember">${t.internal === 'newtab' ? '✦' : (t.internal[0] || 'e')}</div>`
  if (t.favicon) return `<img src="${escapeHtml(t.favicon)}" data-fb="${escapeHtml((t.host || '?').replace(/^www\./, '')[0] || '?')}">`
  return `<div class="fav-fallback">${escapeHtml((t.host || t.title || '?').replace(/^www\./, '')[0] || '?')}</div>`
}

// ------------------------------------------------------------ tabs rendering
const tabEls = new Map()
let firstRender = true
function renderTabs() {
  const list = $('#tabs'), pinned = $('#pinned')
  const seen = new Set()
  const pinnedOrder = [], normalOrder = []
  for (const t of S.tabs) {
    seen.add(t.id)
    let e = tabEls.get(t.id)
    const kind = t.pinned ? 'ptab' : 'tab'
    if (!e || e.dataset.kind !== kind) {
      e?.remove()
      e = makeTabEl(t, kind)
      if (!firstRender && kind === 'tab') e.classList.add('enter')
      tabEls.set(t.id, e)
    }
    updateTabEl(e, t)
    ;(t.pinned ? pinnedOrder : normalOrder).push(e)
  }
  for (const [id, e] of tabEls) if (!seen.has(id)) { e.remove(); tabEls.delete(id) }
  pinnedOrder.forEach((e, i) => { if (pinned.children[i] !== e) pinned.insertBefore(e, pinned.children[i] || null) })
  normalOrder.forEach((e, i) => { if (list.children[i] !== e) list.insertBefore(e, list.children[i] || null) })
  firstRender = false
  const a = list.querySelector('.tab.active')
  if (a) a.scrollIntoView({ block: 'nearest' })
}

function makeTabEl(t, kind) {
  const e = el('div', kind)
  e.dataset.id = t.id
  e.dataset.kind = kind
  e.draggable = true
  if (kind === 'tab') e.innerHTML = `<div class="fav"></div><span class="blocked-dot"></span><div class="title"></div><button class="audio" hidden></button><button class="x" title="Close tab (⌘W)">${icon('close', 13)}</button>`
  else e.innerHTML = `<div class="fav"></div>`
  e.addEventListener('mousedown', ev => {
    if (ev.button === 1) { ev.preventDefault(); ember.cmd('closeTab', t.id); return }
    if (ev.button === 0 && !ev.target.closest('.x, .audio')) ember.cmd('selectTab', t.id)
  })
  e.addEventListener('auxclick', ev => { if (ev.button === 1) ev.preventDefault() })
  e.addEventListener('contextmenu', ev => { ev.preventDefault(); ember.cmd('tabMenu', t.id) })
  e.querySelector('.x')?.addEventListener('click', ev => { ev.stopPropagation(); ember.cmd('closeTab', t.id) })
  e.querySelector('.audio')?.addEventListener('click', ev => { ev.stopPropagation(); ember.cmd('tabMenu', t.id) })
  // drag & drop reordering
  e.addEventListener('dragstart', ev => { ev.dataTransfer.setData('ember/tab', String(t.id)); ev.dataTransfer.effectAllowed = 'move'; e.classList.add('dragging') })
  e.addEventListener('dragend', () => { e.classList.remove('dragging'); document.querySelectorAll('.drop-before,.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after')) })
  e.addEventListener('dragover', ev => {
    if (!ev.dataTransfer.types.includes('ember/tab')) return
    ev.preventDefault()
    const r = e.getBoundingClientRect()
    const after = kind === 'tab' ? ev.clientY > r.top + r.height / 2 : ev.clientX > r.left + r.width / 2
    e.classList.toggle('drop-after', after); e.classList.toggle('drop-before', !after)
  })
  e.addEventListener('dragleave', () => e.classList.remove('drop-before', 'drop-after'))
  e.addEventListener('drop', ev => {
    ev.preventDefault()
    const id = Number(ev.dataTransfer.getData('ember/tab'))
    const after = e.classList.contains('drop-after')
    e.classList.remove('drop-before', 'drop-after')
    if (id === t.id) return
    const others = S.tabs.filter(x => x.id !== id)
    let idx = others.findIndex(x => x.id === t.id) + (after ? 1 : 0)
    ember.cmd('moveTab', id, idx)
  })
  return e
}

function updateTabEl(e, t) {
  e.classList.toggle('active', t.id === S.activeId)
  e.title = t.title + (t.url && !t.internal ? '\n' + t.url : '')
  const favKey = [t.loading, t.favicon, t.internal, t.crashed, t.host].join('|')
  const fav = e.querySelector('.fav')
  if (fav.dataset.k !== favKey) { fav.dataset.k = favKey; fav.innerHTML = favHtml(t) }
  const title = e.querySelector('.title')
  if (title && title.textContent !== t.title) title.textContent = t.title
  const audio = e.querySelector('.audio')
  if (audio) {
    const show = t.audible || t.muted
    audio.hidden = !show
    if (show) audio.innerHTML = icon(t.muted ? 'mute' : 'volume', 14)
  }
}

// ------------------------------------------------------------ toolbar rendering
const omni = $('#omni-input')
let omniEditing = false
function displayUrl(t) {
  if (!t || t.internal === 'newtab' || !t.url) return ''
  if (t.internal) return t.url.replace(/\/$/, '')
  return t.url
}
function renderToolbar() {
  const t = active()
  $('#btn-back').disabled = !t?.canGoBack
  $('#btn-forward').disabled = !t?.canGoForward
  $('#btn-reload').innerHTML = icon(t?.loading ? 'stop' : 'reload', t?.loading ? 15 : 16)
  $('#btn-reload').title = t?.loading ? 'Stop' : 'Reload (⌘R)'
  if (!omniEditing) omni.value = displayUrl(t)
  const oi = $('#omni-icon')
  const iconName = !t || t.internal === 'newtab' || !t.url ? 'search' : t.internal ? 'sparkle' : t.secure ? 'lock' : 'globe'
  if (oi.dataset.k !== iconName) { oi.dataset.k = iconName; oi.innerHTML = icon(iconName, 14) }
  oi.classList.toggle('secure', !!t?.secure)
  const star = $('#btn-star')
  star.hidden = !t || !!t.internal || !t.url
  star.classList.toggle('on', !!t?.bookmarked)
  const z = $('#zoom-ind')
  z.hidden = !t || Math.abs(t.zoom - 1) < 0.01
  if (!z.hidden) z.textContent = Math.round(t.zoom * 100) + '%'
  // shields
  const sh = $('#btn-shields')
  const shieldsApplicable = t && !t.internal && t.host
  sh.classList.toggle('off', !!shieldsApplicable && !t.shieldsOn)
  sh.querySelector('.ic').outerHTML = icon(shieldsApplicable && !t.shieldsOn ? 'shieldOff' : 'shield', 18)
  $('#shield-count').textContent = shieldsApplicable && t.shieldsOn && t.blocked ? (t.blocked > 99 ? '99+' : t.blocked) : ''
  $('#crash').hidden = !t?.crashed
  if (!$('#shield-pop').hidden) renderShieldPop()
  document.title = t ? t.title + ' — Ember' : 'Ember'
}

function render() { renderTabs(); renderToolbar() }

// ------------------------------------------------------------ bookmarks bar
function faviconFor(url) {
  try { return `https://www.google.com/s2/favicons?sz=32&domain_url=${encodeURIComponent(new URL(url).origin)}` } catch { return '' }
}
function renderBookmarks() {
  const bar = $('#bookmarks-bar')
  bar.innerHTML = ''
  if (!bookmarks.bar.length) {
    bar.appendChild(el('span', 'bm-empty', 'For quick access, bookmark pages with ⌘D or import from Chrome in Settings.'))
    return
  }
  for (const b of bookmarks.bar) {
    const e = el('button', 'bm')
    if (b.type === 'folder') {
      e.innerHTML = `${icon('folder', 14)}<span>${escapeHtml(b.title || 'Folder')}</span>`
      e.addEventListener('click', () => { const r = e.getBoundingClientRect(); ember.cmd('bookmarkFolder', b.id, r.left, r.bottom + 2) })
    } else {
      e.innerHTML = `<img src="${faviconFor(b.url)}" data-hide="1">${b.title ? `<span>${escapeHtml(b.title)}</span>` : ''}`
      if (!b.title) e.classList.add('icon-only')
      e.title = b.title ? `${b.title}\n${b.url}` : b.url
      e.addEventListener('click', ev => ember.cmd('navigate', b.url, ev.metaKey))
      e.addEventListener('auxclick', ev => { if (ev.button === 1) ember.cmd('navigate', b.url, true) })
    }
    e.addEventListener('contextmenu', ev => { ev.preventDefault(); ember.cmd('bookmarkContext', b.id) })
    bar.appendChild(e)
  }
}

// ------------------------------------------------------------ settings application
function applySettings() {
  document.body.classList.toggle('no-bm', !settings.showBookmarksBar)
  document.body.classList.toggle('side-collapsed', !settings.sidebarPinned)
  document.body.classList.toggle('ai-open', !!settings.aiPanelOpen)
  $('#btn-ai').classList.toggle('on', !!settings.aiPanelOpen)
  if (settings.aiPanelWidth) document.documentElement.style.setProperty('--ai', settings.aiPanelWidth + 'px')
  $('#sf-collapse').title = settings.sidebarPinned ? 'Collapse sidebar' : 'Expand sidebar'
  setMode(settings.aiMode || 'chat', false)
  $('#ai-pagectx').classList.toggle('on', settings.aiIncludePage !== false)
  $('#ai-perm').innerHTML = settings.aiPermission === 'ask' ? 'Asks before each action. <button id="perm-toggle">Allow all</button>' : 'Full control. <button id="perm-toggle">Ask before acting</button>'
  $('#perm-toggle')?.addEventListener('click', () => setSetting({ aiPermission: settings.aiPermission === 'ask' ? 'full' : 'ask' }))
  trackLayout(320)
}
function setSetting(patch) {
  Object.assign(settings, patch)
  applySettings()
  ember.cmd('setSettings', patch)
}

// ------------------------------------------------------------ toolbar actions
$('#btn-back').onclick = () => ember.cmd('back')
$('#btn-forward').onclick = () => ember.cmd('forward')
$('#btn-reload').onclick = (e) => active()?.loading ? ember.cmd('stop') : ember.cmd('reload', e.shiftKey)
$('#btn-star').onclick = () => { $('#btn-star').classList.remove('pop-anim'); void $('#btn-star').offsetWidth; $('#btn-star').classList.add('pop-anim'); ember.cmd('toggleBookmark') }
$('#btn-sidebar').onclick = () => setSetting({ sidebarPinned: !settings.sidebarPinned })
$('#sf-collapse').onclick = () => { endPeek(); setSetting({ sidebarPinned: !settings.sidebarPinned }) }
$('#btn-ai').onclick = () => toggleAI()
$('#ai-close').onclick = () => toggleAI(false)
$('#btn-profile').onclick = () => ember.cmd('profileMenu')
$('#btn-menu').onclick = () => ember.cmd('appMenu')
$('#new-tab').onclick = () => ember.cmd('newTab')
$('#sf-bookmarks').onclick = () => ember.cmd('newTab', 'ember://bookmarks/')
$('#sf-history').onclick = () => ember.cmd('newTab', 'ember://history/')
$('#sf-ext').onclick = () => ember.cmd('newTab', 'ember://settings/#extensions')
$('#sf-settings').onclick = () => ember.cmd('newTab', 'ember://settings/')
$('#crash-reload').onclick = () => ember.cmd('reload')
$('#tabs').addEventListener('dblclick', e => { if (e.target === $('#tabs')) ember.cmd('newTab') })
$('#sidebar-panel').addEventListener('dblclick', e => { if (e.target.classList.contains('spacer')) ember.cmd('newTab') })

function toggleAI(force) {
  const open = force ?? !settings.aiPanelOpen
  setSetting({ aiPanelOpen: open })
  if (open) setTimeout(() => $('#ai-input').focus(), 260)
  else ember.cmd('focusTab')
}

// sidebar peek (hover to expand when collapsed), Brave-style
let peekTimer = null
$('#sidebar').addEventListener('mouseenter', () => {
  if (settings.sidebarPinned) return
  clearTimeout(peekTimer)
  peekTimer = setTimeout(() => { overlay('peek', true); document.body.classList.add('peek') }, 220)
})
$('#sidebar').addEventListener('mouseleave', endPeek)
function endPeek() {
  clearTimeout(peekTimer)
  if (!document.body.classList.contains('peek')) return
  document.body.classList.remove('peek')
  setTimeout(() => { if (!document.body.classList.contains('peek')) overlay('peek', false) }, 230)
}

// ------------------------------------------------------------ omnibox
let sugs = [], sugSel = 0, sugReq = 0, typed = ''
omni.addEventListener('focus', () => {
  omniEditing = true
  $('#omnibox').classList.add('focus')
  requestAnimationFrame(() => omni.select())
})
omni.addEventListener('blur', () => {
  setTimeout(() => {
    if (document.activeElement === omni) return
    omniEditing = false
    $('#omnibox').classList.remove('focus')
    hideOmniPop()
    renderToolbar()
  }, 120)
})
omni.addEventListener('input', () => { typed = omni.value; fetchSugs(omni.value) })
omni.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!sugs.length) return
    e.preventDefault()
    sugSel = (sugSel + (e.key === 'ArrowDown' ? 1 : -1) + sugs.length) % sugs.length
    const s = sugs[sugSel]
    if (s.kind !== 'ai') omni.value = s.kind === 'search' ? s.text : s.url
    renderOmniPop()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const s = sugs[sugSel]
    if (s && s.kind === 'ai') return askFromOmni(typed || omni.value)
    const v = omni.value.trim()
    if (!v) return
    if (/^(@claude|\?)\s/i.test(v)) return askFromOmni(v.replace(/^(@claude|\?)\s+/i, ''))
    go(v, e.metaKey)
  } else if (e.key === 'Escape') {
    if (!$('#omni-pop').hidden) { hideOmniPop(); omni.value = typed || omni.value }
    else { omni.value = displayUrl(active()); omni.blur(); ember.cmd('focusTab') }
  } else if (e.key === 'Tab' && sugs[sugSel]?.kind === 'ai') {
    e.preventDefault(); askFromOmni(typed || omni.value)
  }
})
function go(v, newTab) {
  hideOmniPop()
  omniEditing = false
  omni.blur()
  ember.cmd('navigate', v, newTab)
}
function askFromOmni(q) {
  hideOmniPop()
  omni.blur(); omniEditing = false; renderToolbar()
  if (!settings.aiPanelOpen) toggleAI(true)
  askAI(q)
}
async function fetchSugs(text) {
  const req = ++sugReq
  if (!text.trim()) { hideOmniPop(); return }
  const r = await ember.cmd('suggest', text)
  if (req !== sugReq || document.activeElement !== omni) return
  sugs = r || []
  sugSel = 0
  renderOmniPop()
}
function renderOmniPop() {
  const pop = $('#omni-pop')
  if (!sugs.length) return hideOmniPop()
  pop.innerHTML = ''
  sugs.forEach((s, i) => {
    const row = el('div', 'sug' + (i === sugSel ? ' sel' : ''))
    const ic = s.kind === 'ai' ? '<span class="ai-logo"></span>' : s.kind === 'bookmark' ? icon('star', 16) : s.kind === 'history' ? icon('history', 16) : s.kind === 'url' ? icon('globe', 16) : icon('search', 16)
    let html = ic
    if (s.kind === 'ai') html += `<span class="t">Ask Claude: <b>${escapeHtml(s.text)}</b></span><span class="tag">Tab ⇥</span>`
    else if (s.kind === 'search') html += `<span class="t">${escapeHtml(s.text)}</span><span class="tag">Google Search</span>`
    else if (s.kind === 'url') html += `<span class="t">${escapeHtml(s.url)}</span>`
    else html += `<span class="t">${escapeHtml(s.text)}</span><span class="u">${escapeHtml(s.url)}</span>`
    row.innerHTML = html
    row.addEventListener('mousedown', ev => {
      ev.preventDefault()
      if (s.kind === 'ai') askFromOmni(s.text)
      else go(s.url, ev.metaKey)
    })
    row.addEventListener('mousemove', () => { if (sugSel !== i) { sugSel = i; pop.querySelectorAll('.sug').forEach((x, j) => x.classList.toggle('sel', j === i)) } })
    pop.appendChild(row)
  })
  const r = $('#omnibox').getBoundingClientRect()
  pop.style.left = r.left + 'px'; pop.style.top = (r.bottom + 6) + 'px'; pop.style.width = r.width + 'px'
  if (pop.hidden) { pop.hidden = false; overlay('omni', true) }
}
function hideOmniPop() { sugs = []; if (!$('#omni-pop').hidden) { $('#omni-pop').hidden = true; overlay('omni', false) } }

// ------------------------------------------------------------ shields popover
$('#btn-shields').onclick = () => {
  const pop = $('#shield-pop')
  if (!pop.hidden) return hidePop('#shield-pop', 'shields')
  closePops()
  renderShieldPop()
  placeUnder(pop, $('#btn-shields'), 320)
  pop.hidden = false
  overlay('shields', true)
}
function renderShieldPop() {
  const t = active()
  const pop = $('#shield-pop')
  const applicable = t && !t.internal && t.host
  const on = applicable && t.shieldsOn
  pop.innerHTML = `
    <div class="sp-head">
      <div class="host">${applicable ? escapeHtml(t.host) : 'Ember Shields'}</div>
      <div class="status">${!applicable ? 'Shields protect you on websites.' : on ? 'Shields are UP for this site' : 'Shields are DOWN for this site'}</div>
    </div>
    ${applicable ? `<div class="sp-row"><div><div style="font-weight:600">Block trackers & ads</div><div style="color:var(--text-3);font-size:11.5px;margin-top:2px">Turn off if this site looks broken</div></div><button class="switch ${on ? 'on' : ''}" id="sp-toggle"></button></div>
    <div class="sp-row"><div style="color:var(--text-2)">Blocked on this page</div><div class="sp-big">${on ? t.blocked : '–'}</div></div>` : ''}
    <div class="sp-row"><div style="color:var(--text-2)">Global Shields</div><button class="switch ${settings.shieldsEnabled ? 'on' : ''}" id="sp-global"></button></div>
    <div class="sp-foot">Blocks ads and trackers using EasyList / EasyPrivacy filter lists.</div>`
  pop.querySelector('#sp-toggle')?.addEventListener('click', () => ember.cmd('toggleShields', t.host))
  pop.querySelector('#sp-global').addEventListener('click', () => setSetting({ shieldsEnabled: !settings.shieldsEnabled }))
}

// ------------------------------------------------------------ downloads
function fmtBytes(n) { if (!n) return '0 B'; const u = ['B', 'KB', 'MB', 'GB']; const i = Math.min(3, Math.floor(Math.log(n) / Math.log(1024))); return (n / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + u[i] }
function renderDownloads() {
  const btn = $('#btn-downloads')
  btn.hidden = !downloads.length
  const prog = downloads.filter(d => d.state === 'progressing')
  const total = prog.reduce((a, d) => a + (d.total || 0), 0), got = prog.reduce((a, d) => a + d.received, 0)
  btn.querySelector('.ring').style.strokeDashoffset = prog.length && total ? String(94.2 * (1 - got / total)) : '94.2'
  if (!$('#dl-pop').hidden) renderDlPop()
}
function renderDlPop() {
  const pop = $('#dl-pop')
  pop.innerHTML = `<div class="dl-head">Downloads <button id="dl-clear">Clear</button></div>` + downloads.map(d => `
    <div class="dl" data-path="${escapeHtml(d.path)}">
      ${icon('page', 22)}
      <div class="meta"><div class="n">${escapeHtml(d.name)}</div>
      <div class="s">${d.state === 'completed' ? fmtBytes(d.total || d.received) + ' — Done' : d.state === 'progressing' ? fmtBytes(d.received) + ' of ' + fmtBytes(d.total) : d.state}</div>
      ${d.state === 'progressing' ? `<div class="bar"><i style="width:${d.total ? (d.received / d.total * 100) : 5}%"></i></div>` : ''}</div>
    </div>`).join('')
  pop.querySelector('#dl-clear').onclick = () => ember.cmd('clearDownloads')
  pop.querySelectorAll('.dl').forEach(row => {
    row.onclick = () => ember.cmd('openDownload', row.dataset.path)
    row.oncontextmenu = (e) => { e.preventDefault(); ember.cmd('showDownload', row.dataset.path) }
  })
}
$('#btn-downloads').onclick = () => {
  const pop = $('#dl-pop')
  if (!pop.hidden) return hidePop('#dl-pop', 'downloads')
  closePops(); renderDlPop(); placeUnder(pop, $('#btn-downloads'), 340); pop.hidden = false; overlay('downloads', true)
}

// ------------------------------------------------------------ find in page
const findInput = $('#find-input')
function openFind() {
  $('#findbar').hidden = false
  trackLayout(100)
  findInput.focus(); findInput.select()
  if (findInput.value) ember.cmd('find', findInput.value)
}
function closeFind() {
  if ($('#findbar').hidden) return
  $('#findbar').hidden = true
  $('#find-count').textContent = ''
  ember.cmd('stopFind')
  trackLayout(100)
  ember.cmd('focusTab')
}
findInput.addEventListener('input', () => ember.cmd('find', findInput.value))
findInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') ember.cmd('find', findInput.value, { findNext: true, forward: !e.shiftKey })
  if (e.key === 'Escape') closeFind()
})
$('#find-next').onclick = () => ember.cmd('find', findInput.value, { findNext: true, forward: true })
$('#find-prev').onclick = () => ember.cmd('find', findInput.value, { findNext: true, forward: false })
$('#find-close').onclick = closeFind

// ------------------------------------------------------------ toast
let toastTimer
function toast(msg) {
  const t = $('#toast')
  t.textContent = msg
  t.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => t.classList.remove('show'), 2400)
}

// ------------------------------------------------------------ AI panel
const log = $('#ai-log'), input = $('#ai-input'), sendBtn = $('#ai-send')
let mode = 'chat'
let busy = false
let cur = null // current assistant message { el, body, text }
let liveActivity = null

function setMode(m, persist = true) {
  mode = m
  document.querySelectorAll('#ai-mode button').forEach(b => b.classList.toggle('on', b.dataset.mode === m))
  $('#ai-agent-note').hidden = m !== 'agent'
  input.placeholder = m === 'agent' ? 'Tell Claude what to do in your browser…' : 'Ask Claude about this page…'
  if (persist) { settings.aiMode = m; ember.cmd('setSettings', { aiMode: m }) }
}
document.querySelectorAll('#ai-mode button').forEach(b => b.onclick = () => setMode(b.dataset.mode))
$('#ai-pagectx').onclick = () => setSetting({ aiIncludePage: !(settings.aiIncludePage !== false) })
$('#ai-new').onclick = () => {
  ember.cmd('ai:reset')
  busy = false; cur = null; liveActivity = null
  log.querySelectorAll('.msg, .activity, .err, .confirm, .thinking').forEach(n => n.remove())
  $('#ai-empty').hidden = false
  updateSend()
  input.focus()
}
document.querySelectorAll('#ai-empty .chips button').forEach(b => b.onclick = () => {
  const q = b.dataset.q
  askAI(q === 'summarize' ? SUMMARIZE : q, b.textContent)
})
const SUMMARIZE = 'Summarize this page. Start with a one-sentence TL;DR, then the key points as bullets. Mention anything I should act on.'

input.addEventListener('input', autosize)
function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; updateSend() }
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) submit() }
  if (e.key === 'Escape') { if (busy) ember.cmd('ai:stop'); else ember.cmd('focusTab') }
})
sendBtn.onclick = () => busy ? ember.cmd('ai:stop') : submit()
function submit() {
  const q = input.value.trim()
  if (!q) return
  input.value = ''; autosize()
  askAI(q)
}
function updateSend() {
  sendBtn.classList.toggle('stop', busy)
  sendBtn.innerHTML = busy ? icon('square', 14) : icon('send', 16)
  sendBtn.disabled = !busy && !input.value.trim()
  sendBtn.title = busy ? 'Stop' : 'Send (Enter)'
}

function scrollLog() { requestAnimationFrame(() => { log.scrollTop = log.scrollHeight }) }

function askAI(prompt, label) {
  if (!settings.aiPanelOpen) toggleAI(true)
  $('#ai-empty').hidden = true
  const u = el('div', 'msg user')
  const b = el('div', 'bubble')
  b.textContent = label || prompt
  u.appendChild(b)
  log.appendChild(u)
  cur = null
  showThinking()
  busy = true; updateSend()
  scrollLog()
  ember.cmd('ai:ask', { prompt, mode, includePage: settings.aiIncludePage !== false })
}

let thinkingEl = null
function showThinking() { hideThinking(); thinkingEl = el('div', 'thinking', '<i></i><i></i><i></i>'); log.appendChild(thinkingEl) }
function hideThinking() { thinkingEl?.remove(); thinkingEl = null }

function ensureAssistant() {
  if (cur) return cur
  hideThinking()
  const m = el('div', 'msg assistant')
  const body = el('div', 'body')
  const tools = el('div', 'tools', `<button class="copy">${icon('copy', 12)} Copy</button>`)
  m.append(body, tools)
  log.appendChild(m)
  cur = { el: m, body, text: '' }
  const me = cur
  tools.querySelector('.copy').onclick = () => { navigator.clipboard.writeText(me.text); toast('Copied') }
  return cur
}

let renderPending = false
function renderCur() {
  if (renderPending || !cur) return
  renderPending = true
  const c = cur
  requestAnimationFrame(() => {
    renderPending = false
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80
    c.body.innerHTML = renderMarkdown(c.text)
    if (nearBottom) log.scrollTop = log.scrollHeight
  })
}

function endActivity() { if (liveActivity) { liveActivity.classList.remove('live'); liveActivity = null } }

function onAI(ev) {
  switch (ev.type) {
    case 'start': break
    case 'turn':
      // a new assistant turn begins (e.g. after a tool call): start a fresh text block if previous had text
      if (cur && cur.text) cur = null
      break
    case 'text': {
      endActivity()
      const c = ensureAssistant()
      c.text += ev.text
      renderCur()
      break
    }
    case 'activity': {
      hideThinking()
      endActivity()
      if (cur && !cur.text) { cur.el.remove() }
      cur = null
      const a = el('div', 'activity live', `<span class="dot"></span><span>${escapeHtml(ev.label)}</span>`)
      log.appendChild(a)
      liveActivity = a
      scrollLog()
      break
    }
    case 'confirm': {
      hideThinking(); endActivity()
      const c = el('div', 'confirm', `<div class="q"><b>Claude wants to:</b> ${escapeHtml(ev.text)}</div><div class="row"><button class="allow">Allow</button><button class="deny">Deny</button></div>`)
      const done = (allow) => { c.classList.add('done'); c.querySelector('.row').innerHTML = allow ? 'Allowed' : 'Denied'; ember.cmd('ai:confirm', ev.id, allow) }
      c.querySelector('.allow').onclick = () => done(true)
      c.querySelector('.deny').onclick = () => done(false)
      log.appendChild(c)
      scrollLog()
      break
    }
    case 'error': {
      hideThinking(); endActivity()
      const e = el('div', 'err')
      e.innerHTML = escapeHtml(ev.message).replace(/`([^`]+)`/g, '<code>$1</code>')
      log.appendChild(e)
      scrollLog()
      break
    }
    case 'done':
      hideThinking(); endActivity()
      busy = false; updateSend()
      if (cur) renderCur()
      cur = null
      break
  }
}

log.addEventListener('click', e => {
  const a = e.target.closest('a[data-href]')
  if (a) { e.preventDefault(); ember.cmd('navigate', a.dataset.href, true); return }
  const cp = e.target.closest('.copy-code')
  if (cp) { navigator.clipboard.writeText(cp.nextElementSibling.textContent); cp.textContent = 'Copied'; setTimeout(() => cp.textContent = 'Copy', 1200) }
})

// panel resize
$('#ai-resize').addEventListener('mousedown', e => {
  e.preventDefault()
  const startX = e.clientX, startW = $('#ai').getBoundingClientRect().width
  document.body.classList.add('ai-resizing')
  overlay('resize', true)
  const move = ev => {
    const w = Math.max(320, Math.min(720, startW + (startX - ev.clientX)))
    document.documentElement.style.setProperty('--ai', w + 'px')
    reportInsets()
  }
  const up = () => {
    removeEventListener('mousemove', move); removeEventListener('mouseup', up)
    document.body.classList.remove('ai-resizing')
    overlay('resize', false)
    const w = Math.round($('#ai').getBoundingClientRect().width)
    settings.aiPanelWidth = w
    ember.cmd('setSettings', { aiPanelWidth: w })
  }
  addEventListener('mousemove', move); addEventListener('mouseup', up)
})

function paintAvatar(el, a) {
  el.style.background = a.avatar ? `center/cover no-repeat url("${a.avatar}")` : a.color
  el.textContent = a.avatar ? '' : (a.name || '?').trim()[0].toUpperCase()
}

// ------------------------------------------------------------ IPC from main
ember.on('init', d => {
  settings = d.settings; account = d.account; bookmarks = d.bookmarks; downloads = d.downloads || []
  const av = $('#btn-profile')
  paintAvatar(av, account)
  av.title = `${account.name} (@${account.username})`
  if (!d.claude?.found) $('#ai-hint').textContent = 'Claude Code not found — install it and sign in to use Claude'
  applySettings(); renderBookmarks(); renderDownloads(); reportInsets()
})
ember.on('account', a => { account = a; paintAvatar($('#btn-profile'), a); $('#btn-profile').title = `${a.name} (@${a.username})` })
ember.on('state', s => { S = s; render() })
ember.on('settings', s => { settings = s; applySettings(); renderToolbar() })
ember.on('bookmarks', b => { bookmarks = b; renderBookmarks() })
ember.on('downloads', d => { downloads = d; renderDownloads() })
ember.on('focus-omnibox', () => { omni.focus(); omni.select() })
ember.on('find-open', openFind)
ember.on('find-close', () => { if (!$('#findbar').hidden) { $('#findbar').hidden = true; $('#find-count').textContent = ''; trackLayout(100) } })
ember.on('find-next', dir => { if ($('#findbar').hidden) openFind(); else ember.cmd('find', findInput.value, { findNext: true, forward: dir > 0 }) })
ember.on('find-result', r => { $('#find-count').textContent = r.total ? `${r.active}/${r.total}` : findInput.value ? '0/0' : '' })
ember.on('toggle', what => {
  if (what === 'sidebar') setSetting({ sidebarPinned: !settings.sidebarPinned })
  if (what === 'bookmarks') setSetting({ showBookmarksBar: !settings.showBookmarksBar })
  if (what === 'ai') toggleAI()
})
ember.on('toast', toast)
ember.on('fullscreen', fs => { document.body.classList.toggle('fullscreen', fs); trackLayout(200) })
ember.on('ai:event', onAI)
ember.on('ai:quick', q => {
  if (!settings.aiPanelOpen) toggleAI(true)
  if (q === 'focus') { setTimeout(() => input.focus(), 260); return }
  if (q === 'summarize') return askAI(SUMMARIZE, 'Summarize this page')
  if (q && q.prompt) return askAI(q.prompt)
})

addEventListener('keydown', e => {
  if (e.key === 'Escape') closePops()
})
// image fallbacks (inline handlers are blocked by CSP)
document.addEventListener('error', e => {
  const img = e.target
  if (img.tagName !== 'IMG') return
  if (img.dataset.fb) img.replaceWith(Object.assign(document.createElement('div'), { className: 'fav-fallback', textContent: img.dataset.fb }))
  else img.style.visibility = 'hidden'
}, true)
updateSend()
