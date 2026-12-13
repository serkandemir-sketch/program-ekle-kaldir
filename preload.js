const { contextBridge, ipcRenderer } = require('electron');

// Sadece uygulamanın kendi kanallarına izin ver
const OK = /^(app|prog|store|add|winget|clean|an|sys|st|ext|bloat|priv|trace|reg|bk|hw|rgb|size):[a-z-]+$/;

contextBridge.exposeInMainWorld('api', {
  invoke: (ch, ...args) => {
    if (!OK.test(ch)) throw new Error('İzin verilmeyen kanal: ' + ch);
    return ipcRenderer.invoke(ch, ...args);
  },
  on: (ch, cb) => {
    if (!OK.test(ch)) throw new Error('İzin verilmeyen kanal: ' + ch);
    ipcRenderer.on(ch, (_e, d) => cb(d));
  },
});
