const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

let win;

// ---------- yardımcılar ----------

function runPS(script, env = {}, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const full = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference="SilentlyContinue";' + script;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', full],
      { env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).trim()));
        resolve(stdout);
      }
    );
  });
}

function parseJSON(text) {
  const t = text.trim();
  if (!t) return [];
  const v = JSON.parse(t);
  return Array.isArray(v) ? v : [v];
}

// "C:\x\uninst.exe" /S  ->  ['C:\x\uninst.exe', '/S']
function splitCommand(cmd) {
  let s = (cmd || '').trim();
  let file, args;
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1);
    file = s.slice(1, end < 0 ? undefined : end);
    args = end < 0 ? '' : s.slice(end + 1).trim();
  } else {
    const m = s.match(/^(.*?\.(?:exe|cmd|bat|com))(?:\s+(.*))?$/i);
    if (m) { file = m[1]; args = (m[2] || '').trim(); }
    else {
      const sp = s.indexOf(' ');
      file = sp < 0 ? s : s.slice(0, sp);
      args = sp < 0 ? '' : s.slice(sp + 1).trim();
    }
  }
  // MSI: kurulum (/I) yerine kaldırma (/X) kullan
  if (/(^|\\)msiexec(\.exe)?$/i.test(file)) {
    file = 'msiexec.exe';
    args = args.replace(/\/I\s*(\{)/i, '/X$1');
  }
  return { file, args };
}

// Start-Process, UAC isteyen kaldırıcıları da doğru başlatır
function startProcess(file, args, wait = true) {
  const script =
    'if ($env:PEK_ARGS) { $p = Start-Process -FilePath $env:PEK_FILE -ArgumentList $env:PEK_ARGS -PassThru } ' +
    'else { $p = Start-Process -FilePath $env:PEK_FILE -PassThru }; ' +
    (wait ? '$p.WaitForExit(); ' : '') + 'Write-Output "ok"';
  return runPS(script, { PEK_FILE: file, PEK_ARGS: args || '' }, 0);
}

// ---------- program listesi ----------

const LIST_SCRIPT = `
$paths = @(
  @{p='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s='Tüm kullanıcılar'},
  @{p='HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s='Tüm kullanıcılar (32-bit)'},
  @{p='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s='Bu kullanıcı'}
)
$out = foreach ($e in $paths) {
  Get-ItemProperty $e.p -ErrorAction SilentlyContinue | Where-Object {
    $_.DisplayName -and $_.SystemComponent -ne 1 -and -not $_.ParentKeyName -and
    $_.ReleaseType -notin @('Update','Hotfix','Security Update') -and ($_.UninstallString -or $_.QuietUninstallString)
  } | ForEach-Object {
    [pscustomobject]@{
      key       = ($_.PSPath -replace '^.*::','')
      name      = [string]$_.DisplayName
      publisher = [string]$_.Publisher
      version   = [string]$_.DisplayVersion
      date      = [string]$_.InstallDate
      size      = [int64]($_.EstimatedSize -as [int64])
      uninstall = [string]$_.UninstallString
      quiet     = [string]$_.QuietUninstallString
      icon      = [string]$_.DisplayIcon
      location  = [string]$_.InstallLocation
      scope     = $e.s
    }
  }
}
@($out) | ConvertTo-Json -Compress -Depth 3
`;

ipcMain.handle('list-programs', async () => {
  const rows = parseJSON(await runPS(LIST_SCRIPT));
  const seen = new Set();
  return rows.filter((r) => {
    const k = (r.name + '|' + r.version).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
});

ipcMain.handle('uninstall', async (_e, prog) => {
  const res = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Kaldır', 'Vazgeç'],
    defaultId: 1,
    cancelId: 1,
    title: 'Programı kaldır',
    message: `"${prog.name}" kaldırılsın mı?`,
    detail: 'Programın kendi kaldırma sihirbazı açılacak. Yönetici izni istenirse onaylamanız gerekir.',
  });
  if (res.response !== 0) return { cancelled: true };
  const { file, args } = splitCommand(prog.uninstall || prog.quiet);
  await startProcess(file, args, true);
  return { ok: true };
});

ipcMain.handle('open-folder', async (_e, dir) => {
  if (dir && fs.existsSync(dir)) { await shell.openPath(dir); return true; }
  return false;
});

ipcMain.handle('get-icon', async (_e, iconPath) => {
  try {
    let p = (iconPath || '').trim().replace(/^"|"$/g, '');
    p = p.replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '');
    if (!p || !fs.existsSync(p)) return null;
    const img = await app.getFileIcon(p, { size: 'normal' });
    return img.isEmpty() ? null : img.toDataURL();
  } catch { return null; }
});

// ---------- Mağaza uygulamaları ----------

ipcMain.handle('list-store', async () => {
  const script = `
  Get-AppxPackage | Where-Object { -not $_.IsFramework -and -not $_.NonRemovable -and $_.SignatureKind -ne 'System' -and -not $_.IsResourcePackage } |
    ForEach-Object { [pscustomobject]@{ name=[string]$_.Name; full=[string]$_.PackageFullName; publisher=([string]$_.Publisher -replace '^CN=([^,]+).*','$1'); version=[string]$_.Version; location=[string]$_.InstallLocation } } |
    ConvertTo-Json -Compress -Depth 2`;
  return parseJSON(await runPS(script));
});

ipcMain.handle('uninstall-store', async (_e, pkg) => {
  const res = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Kaldır', 'Vazgeç'], defaultId: 1, cancelId: 1,
    title: 'Uygulamayı kaldır', message: `"${pkg.name}" kaldırılsın mı?`,
  });
  if (res.response !== 0) return { cancelled: true };
  await runPS('Remove-AppxPackage -Package $env:PEK_PKG', { PEK_PKG: pkg.full });
  return { ok: true };
});

// ---------- Program ekle ----------

ipcMain.handle('install-file', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Kurulum dosyası seç',
    filters: [{ name: 'Kurulum dosyaları', extensions: ['exe', 'msi'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return { cancelled: true };
  const f = r.filePaths[0];
  if (/\.msi$/i.test(f)) await startProcess('msiexec.exe', `/i "${f}"`, true);
  else await startProcess(f, '', true);
  return { ok: true, file: path.basename(f) };
});

function wingetTable(text) {
  const lines = text.split(/\r?\n/).map((l) => l.split('\r').pop());
  const dash = lines.findIndex((l) => /^-{10,}\s*$/.test(l));
  if (dash < 1) return [];
  const header = lines[dash - 1];
  const cols = [];
  for (const m of header.matchAll(/\S+/g)) cols.push(m.index);
  const out = [];
  for (const l of lines.slice(dash + 1)) {
    if (!l.trim()) continue;
    const parts = cols.map((c, i) => l.slice(c, cols[i + 1]).trim());
    if (parts[1]) out.push({ name: parts[0], id: parts[1], version: parts[2] || '', source: parts[cols.length - 1] || '' });
  }
  return out;
}

ipcMain.handle('winget-search', (_e, q) => new Promise((resolve) => {
  execFile('winget', ['search', q, '--accept-source-agreements', '--disable-interactivity'],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 90000 },
    (err, stdout) => resolve({ items: wingetTable(stdout || ''), error: err && !stdout ? err.message : null }));
}));

ipcMain.handle('winget-install', (e, id) => new Promise((resolve) => {
  const p = spawn('winget', ['install', '--id', id, '-e', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'],
    { windowsHide: true });
  const send = (d) => {
    const t = d.toString('utf8').split('\r').pop();
    if (t.trim()) e.sender.send('winget-progress', { id, text: t.trim() });
  };
  p.stdout.on('data', send);
  p.stderr.on('data', send);
  p.on('close', (code) => resolve({ ok: code === 0, code }));
  p.on('error', (err) => resolve({ ok: false, code: -1, error: err.message }));
}));

ipcMain.handle('app-version', () => app.getVersion());

// ---------- pencere ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 780,
    minHeight: 500,
    title: 'Program Ekle Kaldır',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#0f1117',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'web', 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    createWindow();
    if (app.isPackaged) {
      try {
        const { autoUpdater } = require('electron-updater');
        autoUpdater.on('error', () => {});
        autoUpdater.checkForUpdatesAndNotify().catch(() => {});
      } catch {}
    }
  });
  app.on('window-all-closed', () => app.quit());
}
