// Program boyutları: verileri toplar, işçiyi çalıştırır, son sonucu saklar
const { Worker } = require('worker_threads');
const path = require('path');
const fs = require('fs');
const { app, shell } = require('electron');
const { runPS, parseJSON } = require('./ps');
const { listPrograms, listStore } = require('./programs');

const workerPath = path.join(__dirname, 'footprint-worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const cacheFile = () => path.join(app.getPath('userData'), 'boyutlar.json');
let worker = null;
let finish = null;
let runId = 0;

const SOURCES = `
$w = @(Get-ChildItem 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Lxss' -EA SilentlyContinue | ForEach-Object { $p = Get-ItemProperty $_.PSPath; [pscustomobject]@{ name=[string]$p.DistributionName; path=[string]$p.BasePath } })
$d = @(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -in 2,3 -and $_.Size } | ForEach-Object { $_.DeviceID + '\\' })
[pscustomobject]@{ wsl=$w; drives=$d } | ConvertTo-Json -Compress -Depth 3`;

async function scan(sender) {
  stop();
  const id = ++runId;
  const send = (m) => { if (!sender.isDestroyed()) sender.send('size:progress', m); };
  send({ phase: 'Program listesi okunuyor', current: '' });
  const [programs, store, src] = await Promise.all([listPrograms(), listStore().catch(() => []), runPS(SOURCES).then((o) => parseJSON(o)[0])]);
  if (id !== runId) return { cancelled: true };
  return new Promise((resolve) => {
    const w = (worker = new Worker(workerPath));
    finish = resolve;
    const end = (v) => { if (worker === w) { worker = null; finish = null; } w.terminate(); resolve(v); };
    w.on('message', (m) => {
      if (m.type === 'progress') return send(m);
      try { fs.writeFileSync(cacheFile(), JSON.stringify(m.result)); } catch {}
      end(m.result);
    });
    w.on('error', (e) => end({ error: e.message }));
    w.postMessage({ type: 'run', programs, store, wsl: src.wsl || [], drives: src.drives || ['C:\\'] });
  });
}

function stop() {
  runId++;
  if (worker) { worker.terminate(); worker = null; }
  if (finish) { finish({ cancelled: true }); finish = null; }
}

function register(ipcMain) {
  ipcMain.handle('size:scan', (e) => scan(e.sender));
  ipcMain.handle('size:cancel', () => { stop(); return true; });
  ipcMain.handle('size:last', () => { try { return JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); } catch { return null; } });
  ipcMain.handle('size:open', async (_e, p) => {
    if (!fs.existsSync(p)) return false;
    if (fs.statSync(p).isDirectory()) await shell.openPath(p); else shell.showItemInFolder(p);
    return true;
  });
}

module.exports = { register };
