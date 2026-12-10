// Kayıt defteri yedekleri: silmeden önce anahtarları .reg dosyasına aktarır
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { app, shell } = require('electron');
const { runAdminPS } = require('./ps');

function root() {
  return path.join(app.getPath('documents'), 'Program Ekle Kaldır Yedekleri');
}

const stamp = () => new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');

function regExport(key, file) {
  return new Promise((res) => execFile('reg', ['export', key, file, '/y'], { windowsHide: true }, (e) => res(!e)));
}

// keys: tam anahtar yolları (HKEY_CURRENT_USER\... vb). Yedek klasörünü döner.
async function backupKeys(keys, label) {
  const uniq = [...new Set(keys)];
  if (!uniq.length) return null;
  const dir = path.join(root(), `${stamp()}_${label.replace(/[^\wığüşöçİĞÜŞÖÇ -]/g, '').slice(0, 40)}`);
  fs.mkdirSync(dir, { recursive: true });
  let i = 0;
  for (const k of uniq) {
    i++;
    await regExport(k, path.join(dir, `${String(i).padStart(3, '0')}.reg`));
  }
  fs.writeFileSync(path.join(dir, 'anahtarlar.txt'), uniq.join('\r\n'), 'utf8');
  return dir;
}

function list() {
  const r = root();
  if (!fs.existsSync(r)) return [];
  return fs.readdirSync(r, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => {
    const dir = path.join(r, d.name);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.reg'));
    return { name: d.name, dir, files: files.length };
  }).sort((a, b) => b.name.localeCompare(a.name));
}

async function restore(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.reg')).map((f) => path.join(dir, f));
  await runAdminPS('foreach ($f in $PEK_DATA) { reg.exe import $f 2>&1 | Out-Null }; "ok"', files);
  return files.length;
}

function register(ipcMain) {
  ipcMain.handle('bk:list', () => list());
  ipcMain.handle('bk:open', () => { fs.mkdirSync(root(), { recursive: true }); return shell.openPath(root()); });
  ipcMain.handle('bk:restore', (_e, dir) => restore(dir));
}

module.exports = { backupKeys, register };
