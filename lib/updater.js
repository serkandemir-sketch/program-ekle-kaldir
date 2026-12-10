// Uygulama içi güncelleme: yeni sürüm bulununca kullanıcıya sorar, onaylanırsa arka planda indirir,
// bitince "yeniden başlat" seçeneği sunar. Kapatılırsa güncelleme çıkışta kurulur.
const { app } = require('electron');

let updater = null;
let state = { status: 'idle' };
let getWin = () => null;

function send() {
  const w = getWin();
  if (w && !w.isDestroyed()) w.webContents.send('app:update', state);
}
function set(s) { state = { ...state, ...s }; send(); }

function init(ctx) {
  getWin = ctx.win;
  if (!app.isPackaged) return;
  try { updater = require('electron-updater').autoUpdater; } catch { return; }
  updater.autoDownload = false;          // önce kullanıcıya sor
  updater.autoInstallOnAppQuit = true;   // indirildiyse kapanışta kur
  updater.on('update-available', (i) => set({ status: 'available', version: i.version, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes.replace(/<[^>]+>/g, '').trim() : '' }));
  updater.on('update-not-available', () => set({ status: 'none' }));
  updater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent), speed: p.bytesPerSecond, transferred: p.transferred, total: p.total }));
  updater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version }));
  updater.on('error', (e) => { if (state.status === 'downloading') set({ status: 'error', error: String(e && e.message || e).slice(0, 200) }); });
  const check = () => { if (['idle', 'none', 'error'].includes(state.status)) updater.checkForUpdates().catch(() => {}); };
  setTimeout(check, 5000);
  setInterval(check, 4 * 3600 * 1000);   // açık kaldıkça 4 saatte bir denetle
}

function register(ipcMain) {
  ipcMain.handle('app:update-state', () => state);
  ipcMain.handle('app:update-check', async () => {
    if (!updater) return { status: 'dev' };
    try { await updater.checkForUpdates(); } catch (e) { set({ status: 'error', error: e.message }); }
    return state;
  });
  ipcMain.handle('app:update-download', () => {
    if (!updater || state.status !== 'available') return false;
    set({ status: 'downloading', percent: 0 });
    updater.downloadUpdate().catch((e) => set({ status: 'error', error: e.message }));
    return true;
  });
  ipcMain.handle('app:update-install', () => {
    if (!updater || state.status !== 'ready') return false;
    setImmediate(() => updater.quitAndInstall(true, true)); // sessiz kur, sonra uygulamayı aç
    return true;
  });
}

module.exports = { init, register };
