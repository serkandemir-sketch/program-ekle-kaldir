const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { isAdmin, runPS } = require('./lib/ps');

let win;
const ctx = { win: () => win };

// Windows'un pencere örtüşme tespiti bazı sistemlerde (sanal makine, uzak masaüstü) pencereyi
// "gizli" sanıp çizimi durduruyor; boş ekran olmasın diye kapatıyoruz.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const updater = require('./lib/updater');
for (const m of ['programs', 'cleaner', 'analyzer', 'sysinfo', 'maintenance', 'tracer', 'regclean', 'backup', 'updater', 'hardware', 'openrgb', 'footprint']) {
  require('./lib/' + m).register(ipcMain, ctx);
}

ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('app:is-admin', () => isAdmin());
ipcMain.handle('app:relaunch-admin', async () => {
  // önce kilidi bırak ki yeni (yönetici) örnek açılabilsin
  app.releaseSingleInstanceLock();
  try {
    await runPS('Start-Process -FilePath $env:PEK_EXE -Verb RunAs', { PEK_EXE: process.execPath }, 60000);
    app.quit();
    return true;
  } catch {
    app.requestSingleInstanceLock();
    return false;
  }
});

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 900,
    minHeight: 560,
    title: 'Program Ekle Kaldır',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#0f1117',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.setMenu(null);
  win.webContents.on('render-process-gone', () => { if (!win.isDestroyed()) win.reload(); });
  win.loadFile(path.join(__dirname, 'web', 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    createWindow();
    updater.init(ctx);
  });
  app.on('window-all-closed', () => app.quit());
}
