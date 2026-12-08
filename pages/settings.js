/* global call, $, $$, esc, toast */
let S = {}

function sw(id, key, invert = false) {
  const b = $(id)
  const val = () => invert ? S[key] === false : S[key] !== false && !!S[key]
  b.classList.toggle('on', val())
  b.onclick = async () => { S = await call('setSettings', { [key]: invert ? val() : !val() }); render() }
}

async function render() {
  S = await call('getSettings')
  sw('#ap-side', 'sidebarPinned'); sw('#ap-bm', 'showBookmarksBar'); sw('#sh-on', 'shieldsEnabled'); sw('#st-restore', 'restoreTabs')
  $('#ai-page').classList.toggle('on', S.aiIncludePage !== false)
  $('#ai-page').onclick = async () => { S = await call('setSettings', { aiIncludePage: S.aiIncludePage === false }); render() }
  $('#imp-auto').classList.toggle('on', S.autoSyncChrome !== false)
  $('#imp-auto').onclick = async () => { S = await call('setSettings', { autoSyncChrome: S.autoSyncChrome === false }); render() }
  $('#ai-model').value = S.aiModel || 'default'
  $('#ai-perm').value = S.aiPermission || 'full'
  $('#sh-total').textContent = (S.blockedTotal || 0).toLocaleString()
  const hosts = S.shieldsDisabledHosts || []
  $('#sh-hosts').innerHTML = hosts.length ? hosts.map(h => `<span class="host">${esc(h)}<button data-h="${esc(h)}" title="Turn Shields back on">✕</button></span>`).join('') : '<span class="muted small">None. Shields are up everywhere.</span>'
  $$('#sh-hosts button').forEach(b => b.onclick = async () => { S = await call('setSettings', { shieldsDisabledHosts: hosts.filter(x => x !== b.dataset.h) }); render() })
}
$('#ai-model').onchange = e => call('setSettings', { aiModel: e.target.value }).then(() => toast('Model updated'))
$('#ai-perm').onchange = e => call('setSettings', { aiPermission: e.target.value }).then(() => toast('Saved'))

// ---------------- account
async function renderAccount() {
  const a = await call('account')
  const av = $('#acct-av')
  av.style.background = a.avatar ? `center/cover no-repeat url("${a.avatar}")` : a.color
  av.querySelector('.av-txt').textContent = a.avatar ? '' : a.name[0].toUpperCase()
  $('#av-remove').disabled = !a.avatar
  const colors = await call('avatarColors')
  $('#av-colors').innerHTML = colors.map(c => `<button class="sw ${c === a.color ? 'on' : ''}" data-c="${c}" style="background:${c}"></button>`).join('')
  $$('#av-colors .sw').forEach(b => b.onclick = async () => { await call('setAvatarColor', b.dataset.c); renderAccount() })
  $('#acct-name').textContent = a.name
  $('#acct-user').textContent = `@${a.username} · Ember account since ${new Date(a.createdAt).toLocaleDateString()}`
  $('#rename').value = a.name
  $('#autologin').classList.toggle('on', a.autoLogin)
  $('#autologin').onclick = async () => { await call('setAutoLogin', !a.autoLogin); renderAccount() }
}
const pickAvatar = async () => { try { if (await call('pickAvatar')) { renderAccount(); toast('Profile picture updated') } } catch (e) { toast(cleanErr(e)) } }
$('#acct-av').onclick = pickAvatar
$('#av-pick').onclick = pickAvatar
$('#av-remove').onclick = async () => { await call('removeAvatar'); renderAccount(); toast('Photo removed') }
$('#rename-btn').onclick = async () => { await call('renameAccount', $('#rename').value); renderAccount(); toast('Name updated') }
$('#signout').onclick = () => call('signOut')
$('#pw-btn').onclick = async () => {
  try { await call('changePassword', $('#pw-old').value, $('#pw-new').value); $('#pw-old').value = $('#pw-new').value = ''; toast('Password changed') }
  catch (e) { toast(cleanErr(e)) }
}
$('#del-btn').onclick = async () => { try { await call('deleteAccount', $('#del-pw').value) } catch (e) { toast(cleanErr(e)) } }
const cleanErr = e => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

// ---------------- claude
async function renderClaude() {
  $('#cl-title').textContent = 'Checking Claude…'
  $('#cl-dot').className = 'status-dot'
  const c = await call('claudeInfo')
  const dot = $('#cl-dot'), t = $('#cl-title'), d = $('#cl-desc')
  if (!c.found) {
    dot.className = 'status-dot bad'
    t.textContent = 'Claude Code isn’t installed'
    d.innerHTML = 'Install it from <a href="https://claude.com/code">claude.com/code</a>, then run <code>claude</code> in Terminal once to sign in with your Claude account.'
    return
  }
  const auth = c.auth || {}
  const loggedIn = auth.loggedIn ?? auth.logged_in ?? (auth.raw ? !/not logged in|no auth/i.test(auth.raw) : true)
  dot.className = 'status-dot ' + (loggedIn ? 'ok' : 'bad')
  t.innerHTML = loggedIn ? `Connected to Claude <span class="pill ok">${esc(c.version || '')}</span>` : 'Claude Code isn’t signed in'
  const who = auth.email || auth.account?.email || auth.emailAddress || ''
  const plan = auth.subscriptionType || auth.subscription || auth.plan || auth.authMethod || ''
  d.innerHTML = loggedIn
    ? `${who ? esc(who) + ' · ' : ''}${plan ? esc(String(plan)) + ' · ' : ''}<span class="muted">${esc(c.path)}</span>`
    : 'Open Terminal, run <code>claude</code>, and sign in with your Claude Pro/Max account.'
}
$('#cl-recheck').onclick = renderClaude

// ---------------- extensions
async function renderExtensions(list) {
  list = list || await call('extensions')
  const box = $('#ext-list')
  if (!list.length) { box.innerHTML = '<div class="ext"><span class="muted">No extensions installed yet.</span></div>'; return }
  box.innerHTML = list.map(x => `<div class="ext">
    ${x.icon ? `<img src="${x.icon}">` : '<div class="noimg">🧩</div>'}
    <div class="grow"><div class="t">${esc(x.name)} <span class="pill">v${esc(x.version)}</span>${x.mv === 2 ? '<span class="pill">MV2</span>' : ''}</div><div class="d">${esc(x.description || x.id)}</div></div>
    ${x.options ? `<button class="btn" data-open="${esc(x.options)}">Options</button>` : ''}
    <button class="btn danger" data-rm="${esc(x.id)}">Remove</button></div>`).join('')
  box.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => { b.disabled = true; renderExtensions(await call('removeExtension', b.dataset.rm)); toast('Extension removed') })
  bindOpen()
}
$('#ext-import').onclick = () => importExt($('#ext-import'))
$('#ext-unpacked').onclick = async () => { try { renderExtensions(await call('loadUnpacked')) } catch (e) { toast(cleanErr(e)) } }
$('#ext-id-btn').onclick = async () => {
  const b = $('#ext-id-btn'); b.disabled = true; b.textContent = 'Installing…'
  try { renderExtensions(await call('installExtensionId', $('#ext-id').value)); $('#ext-id').value = ''; toast('Extension installed') }
  catch (e) { toast(cleanErr(e)) }
  b.disabled = false; b.textContent = 'Install'
}

// ---------------- import
async function renderImport() {
  const profs = await call('chromeProfiles')
  const sel = $('#imp-prof')
  if (!profs.length) { sel.innerHTML = '<option>Google Chrome not found</option>'; sel.disabled = true; $('#imp-bm').disabled = $('#imp-ext').disabled = true; return }
  sel.innerHTML = profs.map(p => `<option value="${esc(p.dir)}">${esc(p.name)}${p.email ? ' — ' + esc(p.email) : ''}</option>`).join('')
  sel.value = S.chromeProfile || profs[0].dir
  sel.onchange = async () => { await call('setSettings', { chromeProfile: sel.value }); countExt() }
  countExt()
}
async function countExt() {
  const list = await call('chromeExtensions', $('#imp-prof').value)
  $('#imp-ext-d').textContent = `${list.length} extension${list.length === 1 ? '' : 's'} found in Chrome: ${list.map(x => x.name).slice(0, 4).join(', ')}${list.length > 4 ? '…' : ''}`
}
$('#imp-bm').onclick = async () => {
  const n = await call('importChromeBookmarks', $('#imp-prof').value)
  toast(n ? `Imported ${n} bookmark${n === 1 ? '' : 's'}` : 'Bookmarks already up to date')
}
$('#imp-ext').onclick = () => importExt($('#imp-ext'))
async function importExt(btn) {
  const label = btn.textContent
  btn.disabled = true; btn.textContent = 'Importing…'
  try {
    const r = await call('importChromeExtensions', $('#imp-prof').value || undefined)
    $('#imp-result').innerHTML = r.map(x => `${esc(x.name)} — <span class="pill ${x.status.startsWith('failed') ? 'bad' : 'ok'}">${esc(x.status)}</span>`).join('<br>') || 'No extensions found in Chrome.'
    renderExtensions()
  } catch (e) { toast(cleanErr(e)) }
  btn.disabled = false; btn.textContent = label
}

// ---------------- privacy / startup / about
$('#cd-btn').onclick = async () => {
  await call('clearData', { history: $('#cd-h').checked, cookies: $('#cd-c').checked, cache: $('#cd-x').checked })
  toast('Browsing data cleared')
}
async function renderDefault() {
  const isDef = await call('isDefault')
  $('#def-d').textContent = isDef ? 'Ember is your default browser' : 'Open links from other apps in Ember'
  $('#def-btn').disabled = isDef
  $('#def-btn').textContent = isDef ? 'Default ✓' : 'Make default'
}
$('#def-btn').onclick = async () => { await call('makeDefault'); setTimeout(renderDefault, 1500) }
async function renderAbout() {
  const a = await call('about')
  $('#about-d').innerHTML = `<b>Ember</b> ${esc(a.version)}<br>Chromium ${esc(a.chrome)} · Electron ${esc(a.electron)}<br><span class="muted small">Profile data: ${esc(a.userData)}</span>`
}

function bindOpen() { $$('[data-open]').forEach(b => b.onclick = () => call('openTabUrl', b.dataset.open)) }

// nav highlight
function highlight() {
  const h = location.hash || '#account'
  $$('.side a.nav').forEach(a => a.classList.toggle('on', a.getAttribute('href') === h))
}
addEventListener('hashchange', () => { highlight(); document.querySelector(location.hash)?.scrollIntoView({ behavior: 'smooth' }) })
const io = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) $$('.side a.nav').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + e.target.id))
}, { rootMargin: '-20% 0px -70% 0px' })
$$('section').forEach(s => io.observe(s))

window.ember.on('settings-changed', render)
window.ember.on('extensions-changed', () => renderExtensions())
;(async () => {
  await render()
  renderAccount(); renderClaude(); renderExtensions(); renderImport(); renderDefault(); renderAbout(); bindOpen(); highlight()
  if (location.hash) setTimeout(() => document.querySelector(location.hash)?.scrollIntoView(), 50)
})()
