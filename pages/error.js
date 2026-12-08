const q = new URLSearchParams(location.search)
const url = q.get('url') || ''
const code = Number(q.get('code'))
let host = url
try { host = new URL(url).hostname } catch {}
document.title = host || 'Error'
const msgs = {
  '-105': [`${host}’s server IP address could not be found.`, 'Check the address for typos, or check your connection.'],
  '-106': ['You’re offline', 'Check your Wi-Fi or network cable, then try again.'],
  '-102': [`${host} refused to connect.`, 'The site may be down, or blocking connections.'],
  '-118': [`${host} took too long to respond.`, 'The site may be busy. Try again in a moment.'],
  '-200': ['Your connection isn’t private', `Ember couldn’t verify ${host}’s security certificate.`],
}
const [h, p] = msgs[String(code)] || (String(code).startsWith('-2') ? msgs['-200'] : [`Can’t reach ${host}`, 'Something went wrong loading this page.'])
document.getElementById('h').textContent = h
document.getElementById('p').textContent = p
document.getElementById('c').textContent = `${q.get('desc') || ''} (${code})`
document.getElementById('retry').onclick = () => { location.href = url }
document.getElementById('search').onclick = () => { location.href = 'https://www.google.com/search?q=' + encodeURIComponent(host || url) }
