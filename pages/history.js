/* global call, $, esc, fav, toast */
let H = []
function dayLabel(t) {
  const d = new Date(t), now = new Date()
  const start = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(now) - start(d)) / 864e5)
  const long = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined })
  return diff === 0 ? 'Today — ' + long : diff === 1 ? 'Yesterday — ' + long : long
}
function render() {
  const q = $('#q').value.trim().toLowerCase()
  const items = (q ? H.filter(h => h.url.toLowerCase().includes(q) || (h.title || '').toLowerCase().includes(q)) : H).slice(0, 1500)
  const list = $('#list')
  if (!items.length) { list.innerHTML = `<div class="empty">${q ? 'No results' : 'Your browsing history will appear here.'}</div>`; return }
  const groups = []
  for (const h of items) {
    const k = dayLabel(h.time)
    if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, items: [] })
    groups[groups.length - 1].items.push(h)
  }
  list.innerHTML = groups.map(g => `<div class="day">${esc(g.k)}</div><div class="card">${g.items.map(h => `
    <div class="h" data-url="${esc(h.url)}" data-time="${h.time}"><span class="tm">${new Date(h.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
    <img src="${fav(h.url)}"><div class="grow"><span class="t">${esc(h.title || h.url)}</span><span class="u">${esc(new URL(h.url).hostname)}</span></div>
    <button class="x" title="Remove from history">✕</button></div>`).join('')}</div>`).join('')
  list.querySelectorAll('.h').forEach(r => r.addEventListener('click', async e => {
    if (e.target.closest('.x')) { await call('removeHistory', +r.dataset.time); H = H.filter(h => h.time !== +r.dataset.time); render(); return }
    if (e.metaKey) call('openTab', r.dataset.url, false); else location.href = r.dataset.url
  }))
}
$('#q').addEventListener('input', render)
$('#clear').onclick = async e => { e.preventDefault(); if (confirm('Clear all browsing history for this Ember account?')) { await call('clearHistory'); H = []; render(); toast('History cleared') } }
;(async () => { H = await call('history'); render() })()
