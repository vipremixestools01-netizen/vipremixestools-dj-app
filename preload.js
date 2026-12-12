const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('vip', {
  init: () => ipcRenderer.invoke('init'),
  status: () => ipcRenderer.invoke('auth:status'),
  login: (e, p) => ipcRenderer.invoke('auth:login', e, p),
  logout: () => ipcRenderer.invoke('auth:logout'),
  search: o => ipcRenderer.invoke('catalog:search', o),
  play: id => ipcRenderer.invoke('catalog:play', id),
  preview: id => ipcRenderer.invoke('catalog:preview', id),
  years: mode => ipcRenderer.invoke('catalog:years', mode),
  updates: year => ipcRenderer.invoke('catalog:updates', year),
  downloadMonthZip: (year, month) => ipcRenderer.invoke('catalog:downloadMonthZip', year, month),
  playlists: () => ipcRenderer.invoke('playlist:list'),
  playlistZip: id => ipcRenderer.invoke('playlist:zip', id),
  download: id => ipcRenderer.send('dl:start', id),
  drag: id => ipcRenderer.send('file:drag', id),
  openFolder: () => ipcRenderer.send('app:openFolder'),
  chooseFolder: () => ipcRenderer.invoke('app:chooseFolder'),
  toggleTop: () => ipcRenderer.invoke('app:toggleTop'),
  openSite: () => ipcRenderer.send('app:openSite'),
  on: (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d))
});
