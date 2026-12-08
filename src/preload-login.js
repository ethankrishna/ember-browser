const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('emberLogin', {
  list: () => ipcRenderer.invoke('login:list'),
  create: (data) => ipcRenderer.invoke('login:create', data),
  login: (data) => ipcRenderer.invoke('login:login', data),
})
