/* global emberLogin */
const view = document.getElementById('view')
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const LOGO = '<div class="logo"><svg viewBox="0 0 24 24" fill="#fff"><path d="M12 2c1.2 3.4 4.8 5.3 4.8 9.6A4.8 4.8 0 0 1 12 16.4a4.8 4.8 0 0 1-4.8-4.8c0-1.9.9-3.3 1.9-4.4.2 1.6 1 2.6 2.1 2.9C10.6 7.4 11 4.6 12 2zM6 15.5c1.3 2.6 3.6 4 6 4s4.7-1.4 6-4c.4 3.3-2.4 6.5-6 6.5s-6.4-3.2-6-6.5z"/></svg></div>'
let data = { accounts: [], chromeProfiles: [] }

async function load() {
  data = await emberLogin.list()
  data.accounts.length ? picker() : create(true)
}

function picker() {
  view.innerHTML = `${LOGO}<h1>Who's browsing?</h1><p class="sub">Choose your Ember account</p><div class="profiles"></div>`
  const wrap = view.querySelector('.profiles')
  for (const a of data.accounts) {
    const b = document.createElement('button')
    b.className = 'profile'
    b.innerHTML = `<div class="pav" style="${a.avatar ? `background:center/cover url(${a.avatar})` : `background:${esc(a.color)}`}">${a.avatar ? '' : esc(a.name[0].toUpperCase())}</div><div class="pname">${esc(a.name)}</div><div class="puser">@${esc(a.username)}</div>`
    b.onclick = () => login(a)
    wrap.appendChild(b)
  }
  const add = document.createElement('button')
  add.className = 'profile add'
  add.innerHTML = '<div class="pav">+</div><div class="pname">Add account</div><div class="puser">&nbsp;</div>'
  add.onclick = () => create(false)
  wrap.appendChild(add)
}

function login(a) {
  view.innerHTML = `<form id="f">
    <div class="who"><div class="pav" style="${a.avatar ? `background:center/cover url(${a.avatar})` : `background:${esc(a.color)}`}">${a.avatar ? '' : esc(a.name[0].toUpperCase())}</div></div>
    <h2>Welcome back, ${esc(a.name.split(' ')[0])}</h2><p class="sub">@${esc(a.username)}</p>
    <label>Password</label><input type="password" id="pw" autofocus>
    <label class="check"><input type="checkbox" id="remember"> Keep me signed in on this Mac</label>
    <div class="error" id="err"></div>
    <button class="btn" id="go">Sign in</button>
    <button type="button" class="link" id="back">← Choose a different account</button>
  </form>`
  const f = view.querySelector('#f')
  view.querySelector('#back').onclick = picker
  setTimeout(() => view.querySelector('#pw').focus(), 50)
  f.onsubmit = async (e) => {
    e.preventDefault()
    const btn = view.querySelector('#go')
    btn.disabled = true; btn.textContent = 'Signing in…'
    const r = await emberLogin.login({ id: a.id, password: view.querySelector('#pw').value, remember: view.querySelector('#remember').checked })
    if (!r.ok) {
      btn.disabled = false; btn.textContent = 'Sign in'
      view.querySelector('#err').textContent = r.error
      f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake')
      view.querySelector('#pw').select()
    }
  }
}

function create(first) {
  const profs = data.chromeProfiles
  view.innerHTML = `<form id="f">
    ${first ? LOGO : ''}
    <h2>${first ? 'Welcome to Ember' : 'Create an Ember account'}</h2>
    <p class="sub">Your own private browser profile: tabs, bookmarks, extensions and Claude.</p>
    <label>Your name</label><input type="text" id="name" placeholder="Alex Doe" autofocus>
    <label>Username</label><input type="text" id="user" placeholder="alex" autocapitalize="off">
    <div class="row2">
      <div><label>Password</label><input type="password" id="pw"></div>
      <div><label>Confirm</label><input type="password" id="pw2"></div>
    </div>
    ${profs.length ? `<label class="check"><input type="checkbox" id="imp" checked> Import bookmarks &amp; extensions from Google Chrome</label>
    <div id="profwrap" style="margin-left:22px"><select id="prof">${profs.map(p => `<option value="${esc(p.dir)}">${esc(p.name)}${p.email ? ' — ' + esc(p.email) : ''}</option>`).join('')}</select></div>` : ''}
    <label class="check"><input type="checkbox" id="remember" checked> Keep me signed in on this Mac</label>
    <div class="error" id="err"></div>
    <button class="btn" id="go">Create account</button>
    ${first ? '' : '<button type="button" class="link" id="back">← Back</button>'}
    <p class="note">Ember accounts live only on this Mac. Your password is stored as a salted scrypt hash.</p>
  </form>`
  view.querySelector('#back')?.addEventListener('click', picker)
  const imp = view.querySelector('#imp')
  imp?.addEventListener('change', () => { view.querySelector('#profwrap').style.display = imp.checked ? '' : 'none' })
  const name = view.querySelector('#name'), user = view.querySelector('#user')
  name.addEventListener('input', () => { if (!user.dataset.touched) user.value = name.value.trim().toLowerCase().split(/\s+/)[0]?.replace(/[^a-z0-9._-]/g, '') || '' })
  user.addEventListener('input', () => { user.dataset.touched = '1' })
  setTimeout(() => name.focus(), 50)
  const f = view.querySelector('#f')
  f.onsubmit = async (e) => {
    e.preventDefault()
    const err = view.querySelector('#err')
    const pw = view.querySelector('#pw').value
    if (pw !== view.querySelector('#pw2').value) { err.textContent = 'Passwords don’t match.'; return }
    const btn = view.querySelector('#go')
    btn.disabled = true; btn.textContent = imp?.checked ? 'Setting up & importing from Chrome…' : 'Creating…'
    const r = await emberLogin.create({
      name: name.value, username: user.value, password: pw,
      remember: view.querySelector('#remember').checked,
      importChrome: !!imp?.checked, chromeProfile: view.querySelector('#prof')?.value || 'Default',
    })
    if (!r.ok) { btn.disabled = false; btn.textContent = 'Create account'; err.textContent = r.error; f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake') }
  }
}

load()
