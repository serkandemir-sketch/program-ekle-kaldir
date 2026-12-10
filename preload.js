const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  listPrograms: () => ipcRenderer.invoke('list-programs'),
  uninstall: (p) => ipcRenderer.invoke('uninstall', p),
  openFolder: (d) => ipcRenderer.invoke('open-folder', d),
  getIcon: (p) => ipcRenderer.invoke('get-icon', p),
  listStore: () => ipcRenderer.invoke('list-store'),
  uninstallStore: (p) => ipcRenderer.invoke('uninstall-store', p),
  installFile: () => ipcRenderer.invoke('install-file'),
  wingetSearch: (q) => ipcRenderer.invoke('winget-search', q),
  wingetInstall: (id) => ipcRenderer.invoke('winget-install', id),
  onWingetProgress: (cb) => ipcRenderer.on('winget-progress', (_e, d) => cb(d)),
  version: () => ipcRenderer.invoke('app-version'),
});
