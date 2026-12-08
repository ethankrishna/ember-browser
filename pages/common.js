/* Shared helpers for Ember internal pages */
const call = (name, ...args) => window.ember.call(name, ...args)
const $ = s => document.querySelector(s)
const $$ = s => [...document.querySelectorAll(s)]
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fav = (url, sz = 32) => { try { return `https://www.google.com/s2/favicons?sz=${sz}&domain_url=${encodeURIComponent(new URL(url).origin)}` } catch { return '' } }
function toast(msg) {
  let t = document.querySelector('.toast')
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t) }
  t.textContent = msg
  t.classList.add('show')
  clearTimeout(t._h)
  t._h = setTimeout(() => t.classList.remove('show'), 2200)
}
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.style.visibility = 'hidden' }, true)

const WALLPAPERS = {
  graphite: { name: 'Graphite', css: '#1c1c1f' },
  midnight: { name: 'Midnight', css: '#141a2b' },
  slate: { name: 'Slate', css: '#334155' },
  forest: { name: 'Forest', css: '#1f3a2c' },
  plum: { name: 'Plum', css: '#3b2340' },
  clay: { name: 'Clay', css: '#8a4b38' },
  sand: { name: 'Sand', css: '#c8b89a' },
  sky: { name: 'Sky', css: '#4f7ca8' },
}

function wallpaperCss(w, bing) {
  if (!w) w = { type: 'bing' }
  if (w.type === 'custom') return `url("ember://wallpaper/custom?v=${w.v || 0}") center/cover no-repeat, #111`
  if (w.type === 'bing' && bing) return `url("${bing.url}") center/cover no-repeat, url("${bing.fallback}") center/cover no-repeat, #111`
  if (w.type === 'bing') return WALLPAPERS.graphite.css
  return (WALLPAPERS[w.id] || WALLPAPERS.graphite).css
}

function paintAvatar(el, a) {
  el.style.background = a.avatar ? `center/cover no-repeat url("${a.avatar}")` : a.color
  el.textContent = a.avatar ? '' : (a.name || '?').trim()[0].toUpperCase()
}
