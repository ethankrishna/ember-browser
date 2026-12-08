// Shields: network-level ad & tracker blocking with per-site toggles and counters.
const fs = require('fs')
const path = require('path')
const { ElectronBlocker, fromElectronDetails } = require('@ghostery/adblocker-electron')
const fetch = require('cross-fetch')

let blockerPromise = null

function getBlocker(cacheDir) {
  if (!blockerPromise) {
    const cache = path.join(cacheDir, 'adblock-engine.bin')
    blockerPromise = ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
      path: cache,
      read: fs.promises.readFile,
      write: fs.promises.writeFile,
    }).catch(err => {
      console.error('[shields] failed to load filter lists:', err.message)
      blockerPromise = null
      return null
    })
  }
  return blockerPromise
}

// Attach blocking to a session. `ctx` supplies: isEnabledForWebContents(id) and onBlocked(webContentsId, url)
async function attachShields(ses, cacheDir, ctx) {
  const blocker = await getBlocker(cacheDir)
  if (!blocker) return false
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, cb) => {
    try {
      if (details.resourceType === 'mainFrame' || !details.webContentsId) return cb({})
      if (!ctx.isEnabledForWebContents(details.webContentsId)) return cb({})
      const req = fromElectronDetails(details)
      if (req.isMainFrame()) return cb({})
      const { match, redirect } = blocker.match(req)
      if (redirect) {
        ctx.onBlocked(details.webContentsId, details.url)
        return cb({ redirectURL: redirect.dataUrl })
      }
      if (match) {
        ctx.onBlocked(details.webContentsId, details.url)
        return cb({ cancel: true })
      }
    } catch {}
    cb({})
  })
  return true
}

module.exports = { attachShields }
