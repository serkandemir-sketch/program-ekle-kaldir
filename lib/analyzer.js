// Disk analizi: işçiyi yönetir, ağaç/büyük dosya/çift dosya sorgularını iletir
const { Worker } = require('worker_threads');
const path = require('path');
const fs = require('fs');
const { shell } = require('electron');

let worker = null;
let sender = null;
let reqId = 0;
const pending = new Map();

function workerPath() {
  return path.join(__dirname, 'scan-worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

function start() {
  if (worker) worker.terminate();
  worker = new Worker(workerPath());
  worker.on('message', (m) => {
    if (m.reqId && pending.has(m.reqId)) { pending.get(m.reqId)(m.data); pending.delete(m.reqId); return; }
    if (sender && !sender.isDestroyed()) sender.send('an:event', m);
  });
  worker.on('error', (e) => sender && sender.send('an:event', { type: 'error', message: e.message }));
}

function ask(type, extra = {}) {
  if (!worker) return Promise.resolve(null);
  return new Promise((res) => {
    const id = ++reqId;
    pending.set(id, res);
    worker.postMessage({ type, reqId: id, ...extra });
  });
}

const PROTECT = /^[a-z]:\\(windows|program files|program files \(x86\)|programdata)(\\|$)|^[a-z]:\\[^\\]+\.sys$/i;

function register(ipcMain) {
  ipcMain.handle('an:scan', (e, root) => { sender = e.sender; start(); worker.postMessage({ type: 'scan', root }); return true; });
  ipcMain.handle('an:cancel', () => { if (worker) { worker.terminate(); worker = null; } return true; });
  ipcMain.handle('an:children', (_e, p) => ask('children', { path: p }));
  ipcMain.handle('an:big', () => ask('big'));
  ipcMain.handle('an:dups', (e) => { sender = e.sender; if (worker) worker.postMessage({ type: 'dups' }); return !!worker; });
  ipcMain.handle('an:trash', async (_e, paths) => {
    const ok = [], fail = [];
    for (const p of paths) {
      if (PROTECT.test(p)) { fail.push(p); continue; }
      try { await shell.trashItem(p); ok.push(p); } catch { fail.push(p); }
    }
    if (worker) worker.postMessage({ type: 'forget', paths: ok });
    return { ok, fail };
  });
  ipcMain.handle('an:reveal', (_e, p) => { if (fs.existsSync(p)) shell.showItemInFolder(p); });
}

module.exports = { register };
