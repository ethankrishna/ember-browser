// Preload for web content tabs. Only Ember's own internal pages (ember://)
// receive the privileged `ember` API; regular websites get nothing.
const { contextBridge, ipcRenderer } = require('electron')

if (location.protocol === 'ember:') {
  contextBridge.exposeInMainWorld('ember', {
    call: (name, ...args) => ipcRenderer.invoke('page:call', name, ...args),
    on: (channel, fn) => ipcRenderer.on('page:' + channel, (_e, p) => fn(p)),
  })
}
