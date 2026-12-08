/* global call, $, $$, esc, fav, toast */
let B = { bar: [], other: [] }
let cur = 'bar'
let editing = null
const FOLDER_SVG = '<svg class="fic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>'

function findNode(id, nodes = [...B.bar, ...B.other], path = []) {
  for (const n of nodes) {
    if (n.id === id) return { node: n, path }
    if (n.children) { const r = findNode(id, n.children, [...path, n]); if (r) return r }
  }
  return null
}
function childrenOf(id) { return id === 'bar' ? B.bar : id === 'other' ? B.other : findNode(id)?.node.children || [] }
function titleOf(id) { return id === 'bar' ? 'Bookmarks bar' : id === 'other' ? 'Other bookmarks' : findNode(id)?.node.title || 'Folder' }

function renderFolders() {
  const box = $('#folders')
  const rows = []
  const walk = (nodes, depth) => { for (const n of nodes) if (n.type === 'folder') { rows.push({ id: n.id, title: n.title, depth }); if (depth < 3) walk(n.children || [], depth + 1) } }
  rows.push({ id: 'bar', title: 'Bookmarks bar', depth: 0 }); walk(B.bar, 1)
  rows.push({ id: 'other', title: 'Other bookmarks', depth: 0 }); walk(B.other, 1)
  box.innerHTML = rows.map(r => `<div class="folder-nav ${r.depth ? 'sub' : ''} ${r.id === cur ? 'on' : ''}" data-id="${r.id}" style="padding-left:${12 + r.depth * 14}px">${FOLDER_SVG}<span>${esc(r.title)}</span></div>`).join('')
  box.querySelectorAll('.folder-nav').forEach(f => {
    f.onclick = () => { cur = f.dataset.id; $('#q').value = ''; render() }
    f.addEventListener('dragover', e => { e.preventDefault(); f.classList.add('drop') })
    f.addEventListener('dragleave', () => f.classList.remove('drop'))
    f.addEventListener('drop', async e => { e.preventDefault(); f.classList.remove('drop'); const id = e.dataTransfer.getData('text/bm'); if (id && id !== f.dataset.id) { await call('moveBookmark', id, f.dataset.id); toast('Moved') } })
  })
}

function render() {
  renderFolders()
  const q = $('#q').value.trim().toLowerCase()
  let items
  if (q) {
    items = []
    const walk = nodes => { for (const n of nodes) { if (n.url && ((n.title || '').toLowerCase().includes(q) || n.url.toLowerCase().includes(q))) items.push(n); if (n.children) walk(n.children) } }
    walk([...B.bar, ...B.other])
    $('#title').textContent = `Results for “${$('#q').value}”`
    $('#crumbs').textContent = ''
  } else {
    items = childrenOf(cur)
    $('#title').textContent = titleOf(cur)
    const f = findNode(cur)
    $('#crumbs').textContent = f ? f.path.map(p => p.title).join(' › ') : ''
  }
  const list = $('#list')
  if (!items.length) { list.innerHTML = `<div class="empty">${q ? 'No matching bookmarks' : 'This folder is empty'}</div>`; return }
  list.innerHTML = items.map(n => n.id === editing ? `
    <div class="bm edit" data-id="${n.id}">${n.type === 'folder' ? FOLDER_SVG : `<img src="${fav(n.url)}">`}
      <div class="grow"><input class="field" id="e-title" value="${esc(n.title)}">${n.type === 'url' ? `<input class="field" id="e-url" value="${esc(n.url)}">` : ''}</div>
      <div class="act" style="opacity:1"><button id="e-save">Save</button><button id="e-cancel">Cancel</button></div></div>` : `
    <div class="bm" draggable="true" data-id="${n.id}">${n.type === 'folder' ? FOLDER_SVG : `<img src="${fav(n.url)}">`}
      <div class="grow"><div class="t">${esc(n.title || n.url)}</div>${n.url ? `<div class="u">${esc(n.url)}</div>` : `<div class="u">${(n.children || []).length} items</div>`}</div>
      <div class="act"><button data-a="edit">Edit</button><button data-a="del">Delete</button></div></div>`).join('')
  list.querySelectorAll('.bm:not(.edit)').forEach(row => {
    const id = row.dataset.id
    const { node } = findNode(id)
    row.addEventListener('click', e => {
      const a = e.target.closest('[data-a]')?.dataset.a
      if (a === 'edit') { editing = id; render(); $('#e-title')?.focus(); return }
      if (a === 'del') { call('removeBookmark', id); toast('Deleted'); return }
      if (node.type === 'folder') { cur = id; $('#q').value = ''; render() }
      else if (e.metaKey) call('openTab', node.url, false)
      else location.href = node.url
    })
    row.addEventListener('dragstart', e => { e.dataTransfer.setData('text/bm', id); row.classList.add('dragging') })
    row.addEventListener('dragend', () => row.classList.remove('dragging'))
    row.addEventListener('dragover', e => e.preventDefault())
    row.addEventListener('drop', async e => {
      e.preventDefault()
      const from = e.dataTransfer.getData('text/bm')
      if (!from || from === id) return
      if (node.type === 'folder') await call('moveBookmark', from, id)
      else { const sibs = childrenOf(cur).filter(x => x.id !== from); await call('moveBookmark', from, cur, sibs.findIndex(x => x.id === id)) }
    })
  })
  const save = async () => {
    const patch = { title: $('#e-title').value }
    if ($('#e-url')) patch.url = $('#e-url').value
    await call('updateBookmark', editing, patch)
    editing = null
  }
  $('#e-save')?.addEventListener('click', save)
  $('#e-cancel')?.addEventListener('click', () => { editing = null; render() })
  $('.bm.edit')?.addEventListener('keydown', e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { editing = null; render() } })
}

$('#q').addEventListener('input', render)
$('#add-folder').onclick = async () => { const n = await call('addBookmark', { type: 'folder', title: 'New folder', folderId: cur }); editing = n.id }
$('#add-bm').onclick = async () => { const n = await call('addBookmark', { title: 'New bookmark', url: 'https://', folderId: cur }); editing = n.id }

window.ember.on('bookmarks-changed', async () => { B = await call('bookmarks'); render(); if (editing) $('#e-title')?.select() })
;(async () => {
  B = await call('bookmarks')
  const m = location.hash.match(/edit=([a-f0-9]+)/)
  if (m && findNode(m[1])) { const f = findNode(m[1]); cur = f.path.length ? f.path[f.path.length - 1].id : (B.bar.includes(f.node) ? 'bar' : 'other'); editing = m[1] }
  render()
})()
