// Preload for the browser chrome (toolbar / tabs / AI panel). Trusted, local file.
const { contextBridge, ipcRenderer } = require('electron')

try {
  const { injectBrowserAction } = require('electron-chrome-extensions/browser-action')
  injectBrowserAction()
} catch (e) { console.error('browser-action inject failed', e) }

const CHANNELS = ['init', 'state', 'settings', 'bookmarks', 'account', 'focus-omnibox', 'find-open', 'find-close', 'find-next', 'find-result',
  'toggle', 'toast', 'downloads', 'fullscreen', 'ai:event', 'ai:quick']

contextBridge.exposeInMainWorld('ember', {
  cmd: (name, ...args) => ipcRenderer.invoke('ui:cmd', name, ...args),
  on: (channel, fn) => {
    if (!CHANNELS.includes(channel)) throw new Error('bad channel ' + channel)
    ipcRenderer.on(channel, (_e, payload) => fn(payload))
  },
})
