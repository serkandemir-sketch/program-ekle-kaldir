// Yüklü programlar: listeleme, kaldırma, artık temizliği, zorla kaldırma, Mağaza, kurulum
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { app, dialog, shell } = require('electron');
const { runPS, runPSData, parseJSON, runAdminPS, q } = require('./ps');
const { backupKeys } = require('./backup');
const tracer = require('./tracer');

const E = process.env;

// "C:\x\uninst.exe" /S  ->  { file, args }
function splitCommand(cmd) {
  const s = (cmd || '').trim();
  let file, args;
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1);
    file = s.slice(1, end < 0 ? undefined : end);
    args = end < 0 ? '' : s.slice(end + 1).trim();
  } else {
    const m = s.match(/^(.*?\.(?:exe|cmd|bat|com))(?:\s+(.*))?$/i);
    if (m) { file = m[1]; args = (m[2] || '').trim(); }
    else { const sp = s.indexOf(' '); file = sp < 0 ? s : s.slice(0, sp); args = sp < 0 ? '' : s.slice(sp + 1).trim(); }
  }
  if (/(^|\\)msiexec(\.exe)?$/i.test(file)) { file = 'msiexec.exe'; args = args.replace(/\/I\s*(\{)/i, '/X$1'); }
  return { file, args };
}

function startProcess(file, args, wait = true) {
  const script =
    'if ($env:PEK_ARGS) { $p = Start-Process -FilePath $env:PEK_FILE -ArgumentList $env:PEK_ARGS -PassThru } ' +
    'else { $p = Start-Process -FilePath $env:PEK_FILE -PassThru }; ' +
    (wait ? '$p.WaitForExit(); ' : '') + 'Write-Output "ok"';
  return runPS(script, { PEK_FILE: file, PEK_ARGS: args || '' }, 0);
}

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

async function listPrograms() {
  const rows = parseJSON(await runPS(LIST_SCRIPT));
  const seen = new Set();
  const traces = tracer.listTraces();
  return rows.filter((r) => {
    const k = (r.name + '|' + r.version).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    const { file } = splitCommand(r.uninstall || r.quiet);
    r.broken = /^[a-z]:\\/i.test(file) && !fs.existsSync(file);
    r.traced = !!tracer.findTrace(r, traces);
    return true;
  });
}

// Sessiz kaldırma argümanı tahmini
function quietCommand(p) {
  if (p.quiet) return splitCommand(p.quiet);
  const c = splitCommand(p.uninstall);
  if (c.file === 'msiexec.exe') return { file: c.file, args: c.args + ' /qn /norestart' };
  const f = c.file.toLowerCase();
  if (/unins\d{3}\.exe$/.test(f)) return { file: c.file, args: (c.args + ' /VERYSILENT /SUPPRESSMSGBOXES /NORESTART').trim() }; // Inno Setup
  if (/(uninst|uninstall)[^\\]*\.exe$/.test(f)) return { file: c.file, args: (c.args + ' /S').trim() }; // NSIS
  return null;
}

// ---------- artıklar ----------

const norm = (s) => (s || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/\b(x64|x86|64-bit|32-bit|64 bit|32 bit|version|sürüm|v?\d+(\.\d+)+)\b/g, ' ')
  .replace(/[^a-z0-9ığüşöç]+/g, '').trim();
const normPub = (s) => norm((s || '').replace(/,?\s*(inc|ltd|llc|gmbh|corp|corporation|co|company|s\.?a\.?|limited|a\.s\.?|software|technologies|team|community|developers?)\.?\b/gi, ' '));
const SHARED = /^(microsoft|windows|commonfiles|common files|packages|temp|google|mozilla|intel|nvidia|amd|realtek|programs|installer|package cache|windowsapps|microsoft shared|dotnet|reference assemblies|internet explorer|windows defender|windows nt|windows mail|windows media player|windows photo viewer|windowspowershell|modifiablewindowsapps)$/i;

function matches(dirName, keys) {
  const d = norm(dirName);
  if (d.length < 3) return false;
  return keys.some((k) => k.length >= 3 && (d === k || (d.length >= 5 && k.startsWith(d)) || (k.length >= 5 && d.startsWith(k))));
}

async function findLeftovers(p, { force = false } = {}) {
  const items = [];
  const add = (type, target, extra = {}) => { if (!items.some((i) => i.type === type && i.target.toLowerCase() === target.toLowerCase() && i.value === extra.value)) items.push({ type, target, checked: true, ...extra }); };
  const nameKey = norm(p.name);
  const firstWord = norm((p.name || '').split(/[\s\-_]/)[0]);
  const pubKey = normPub(p.publisher);
  const keys = [nameKey, firstWord.length >= 5 ? firstWord : null].filter(Boolean);
  const pubOk = pubKey.length >= 3 && !/^microsoft/.test(pubKey);

  // kurulum klasörü
  const loc = (p.location || '').replace(/^"|"$/g, '').replace(/\\$/, '');
  const locOk = loc && /^[a-z]:\\.+\\.+/i.test(loc) && !/^[a-z]:\\(windows|program files|program files \(x86\)|programdata|users)$/i.test(loc);
  if (locOk && fs.existsSync(loc)) add('dir', loc, { reason: 'Kurulum klasörü' });

  // bilinen kök klasörler
  const roots = [E.ProgramFiles, E['ProgramFiles(x86)'], E.ProgramData, E.LOCALAPPDATA, E.APPDATA,
    path.join(E.USERPROFILE, 'AppData', 'LocalLow'), path.join(E.USERPROFILE, 'Documents'),
    path.join(E.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(E.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')].filter(Boolean);
  for (const r of roots) {
    let ents;
    try { ents = fs.readdirSync(r, { withFileTypes: true }); } catch { continue; }
    const isDocs = r.endsWith('Documents');
    for (const e of ents) {
      if (!e.isDirectory() || SHARED.test(e.name)) continue;
      const full = path.join(r, e.name);
      if (matches(e.name, keys)) { add('dir', full, { reason: 'Programla aynı adlı klasör' }); continue; }
      if (!isDocs && pubOk && norm(e.name) === pubKey) {
        // yayıncı klasörü: içinde sadece bu program varsa tümü, yoksa eşleşen alt klasör
        let subs; try { subs = fs.readdirSync(full, { withFileTypes: true }).filter((s) => s.isDirectory()); } catch { continue; }
        const hits = subs.filter((s) => matches(s.name, keys));
        if (hits.length && hits.length === subs.length) add('dir', full, { reason: 'Yayıncı klasörü' });
        else hits.forEach((s) => add('dir', path.join(full, s.name), { reason: 'Yayıncı klasöründe program klasörü' }));
      }
    }
  }
  // masaüstü kısayolları
  for (const d of [path.join(E.USERPROFILE, 'Desktop'), path.join(E.PUBLIC || 'C:\\Users\\Public', 'Desktop')]) {
    try { for (const f of fs.readdirSync(d)) if (/\.lnk$/i.test(f) && matches(f.replace(/\.lnk$/i, ''), keys)) add('file', path.join(d, f), { reason: 'Masaüstü kısayolu' }); } catch {}
  }
  // iç içe eşleşmeleri ayıkla (üst klasör varsa alt klasörü gösterme)
  const dirsSorted = items.filter((i) => i.type === 'dir').map((i) => i.target.toLowerCase());
  for (let i = items.length - 1; i >= 0; i--) {
    const t = items[i].target.toLowerCase();
    if (dirsSorted.some((d) => d !== t && t.startsWith(d + '\\'))) items.splice(i, 1);
  }

  // kayıt defteri, servisler, başlangıç girdileri
  const regData = {
    name: p.name, keys, pub: pubOk ? p.publisher : '', pubKey: pubOk ? pubKey : '', loc: locOk ? loc : '',
  };
  const regScript = `
$d = $PEK_DATA
function N($s) { ($s.ToLower() -replace '\\(.*?\\)',' ' -replace '\\b(x64|x86|64-bit|32-bit|v?\\d+(\\.\\d+)+)\\b',' ' -replace '[^a-z0-9ığüşöç]+','') }
function Hit($n) { $x = N $n; if ($x.Length -lt 3) { return $false }; foreach ($k in $d.keys) { if ($x -eq $k -or ($x.Length -ge 5 -and $k.StartsWith($x)) -or ($k.Length -ge 5 -and $x.StartsWith($k))) { return $true } }; $false }
$out = @()
foreach ($root in 'HKCU:\\SOFTWARE','HKLM:\\SOFTWARE','HKLM:\\SOFTWARE\\WOW6432Node') {
  foreach ($k in Get-ChildItem $root -EA SilentlyContinue) {
    if ($k.PSChildName -match '^(Microsoft|Classes|Policies|Windows|WOW6432Node|Clients|RegisteredApplications|Wow6432Node|Intel|Google|Mozilla)$') { continue }
    if (Hit $k.PSChildName) { $out += [pscustomobject]@{type='key'; target=$k.Name; reason='Programla aynı adlı anahtar'}; continue }
    if ($d.pubKey -and (N $k.PSChildName) -eq $d.pubKey) {
      $subs = @(Get-ChildItem $k.PSPath -EA SilentlyContinue)
      $hits = @($subs | Where-Object { Hit $_.PSChildName })
      if ($hits.Count -and $hits.Count -eq $subs.Count) { $out += [pscustomobject]@{type='key'; target=$k.Name; reason='Yayıncı anahtarı'} }
      else { foreach ($h in $hits) { $out += [pscustomobject]@{type='key'; target=$h.Name; reason='Yayıncı anahtarında program'} } }
    }
  }
}
if ($d.loc) {
  $l = $d.loc.ToLower()
  foreach ($rk in 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run') {
    $it = Get-Item $rk -EA SilentlyContinue; if (-not $it) { continue }
    foreach ($v in $it.GetValueNames()) { if ([string]$it.GetValue($v) -and ([string]$it.GetValue($v)).ToLower().Contains($l)) { $out += [pscustomobject]@{type='value'; target=$it.Name; value=$v; reason='Başlangıç girdisi'} } }
  }
  foreach ($s in Get-CimInstance Win32_Service -EA SilentlyContinue) { if ($s.PathName -and $s.PathName.ToLower().Contains($l)) { $out += [pscustomobject]@{type='service'; target=$s.Name; reason="Servis: $($s.DisplayName)"} } }
  foreach ($t in Get-ScheduledTask -EA SilentlyContinue) { foreach ($a in $t.Actions) { if ($a.Execute -and $a.Execute.ToLower().Contains($l)) { $out += [pscustomobject]@{type='task'; target=($t.TaskPath + $t.TaskName); reason='Zamanlanmış görev'}; break } } }
}
@($out) | ConvertTo-Json -Compress
`;
  try {
    const out = await runPSData(regScript, regData);
    for (const r of parseJSON(out)) add(r.type, r.target, { value: r.value, reason: r.reason });
  } catch {}

  // kaldırma kaydı hâlâ duruyorsa
  if (p.key && (force || p.broken)) {
    const exists = await runPS(`Test-Path -LiteralPath ${q('Registry::' + p.key)}`).then((o) => o.trim() === 'True').catch(() => false);
    if (exists) add('key', p.key, { reason: 'Program Ekle/Kaldır kaydı' });
  }

  // kurulum izlemesi varsa izlenen öğeler
  const tr = tracer.findTrace(p);
  if (tr) {
    for (const f of tr.files || []) if (fs.existsSync(f)) add(fs.statSync(f).isDirectory() ? 'dir' : 'file', f, { reason: 'Kurulum izlemesi' });
    for (const k of tr.keys || []) add('key', k, { reason: 'Kurulum izlemesi', verify: true });
    for (const s of tr.services || []) add('service', s, { reason: 'Kurulum izlemesi (servis)', verify: true });
    for (const t of tr.tasks || []) add('task', t, { reason: 'Kurulum izlemesi (görev)', verify: true });
    for (const v of tr.run || []) add('value', v.key, { value: v.name, reason: 'Kurulum izlemesi (başlangıç)', verify: true });
  }
  // izlemeden gelen kayıt öğelerinin varlığını doğrula
  const toVerify = items.filter((i) => i.verify);
  if (toVerify.length) {
    try {
      const out = await runPSData(`@($PEK_DATA | ForEach-Object {
        switch ($_.type) { 'key' { Test-Path -LiteralPath ('Registry::' + $_.target) } 'service' { [bool](Get-Service -Name $_.target -EA SilentlyContinue) }
          'task' { $n = Split-Path $_.target -Leaf; $tp = $_.target.Substring(0, $_.target.Length - $n.Length); [bool](Get-ScheduledTask -TaskPath $tp -TaskName $n -EA SilentlyContinue) }
          'value' { $i = Get-Item -LiteralPath ('Registry::' + $_.target) -EA SilentlyContinue; [bool]($i -and ($i.GetValueNames() -contains $_.value)) } } }) | ConvertTo-Json -Compress`, toVerify);
      const ok = parseJSON(out);
      toVerify.forEach((it, i) => { if (!ok[i]) items.splice(items.indexOf(it), 1); });
    } catch {}
  }

  // boyutları ekle
  for (const it of items) {
    if (it.type === 'dir' || it.type === 'file') {
      it.size = 0;
      try {
        const { measure } = require('./fsutil');
        it.size = (await measure(it.target)).size;
      } catch {}
    }
  }
  return items;
}

const REMOVE_SCRIPT = `
$res = @()
foreach ($i in $PEK_DATA) {
  $ok = $true
  try {
    switch ($i.type) {
      'dir'     { Remove-Item -LiteralPath $i.target -Recurse -Force -EA Stop }
      'file'    { Remove-Item -LiteralPath $i.target -Force -EA Stop }
      'key'     { Remove-Item -LiteralPath ('Registry::' + $i.target) -Recurse -Force -EA Stop }
      'value'   { Remove-ItemProperty -LiteralPath ('Registry::' + $i.target) -Name $i.value -Force -EA Stop }
      'service' { Stop-Service -Name $i.target -Force -EA SilentlyContinue; sc.exe delete $i.target | Out-Null; if ($LASTEXITCODE -ne 0) { $ok = $false } }
      'task'    { $n = Split-Path $i.target -Leaf; $tp = $i.target.Substring(0, $i.target.Length - $n.Length); Unregister-ScheduledTask -TaskPath $tp -TaskName $n -Confirm:$false -EA Stop }
    }
  } catch { $ok = $false }
  $res += $ok
}
@($res) | ConvertTo-Json -Compress
`;

async function removeLeftovers(items, label) {
  const regKeys = items.filter((i) => i.type === 'key' || i.type === 'value').map((i) => i.target);
  const backup = await backupKeys(regKeys, label || 'artiklar');
  const results = new Array(items.length).fill(false);
  const adminIdx = [];
  const isHKCU = (t) => /^HKEY_CURRENT_USER\\/i.test(t);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.type === 'dir' || it.type === 'file') {
      try { await shell.trashItem(it.target); results[i] = true; continue; } catch {}
      try { fs.rmSync(it.target, { recursive: true, force: true }); results[i] = !fs.existsSync(it.target); if (results[i]) continue; } catch {}
      adminIdx.push(i);
    } else if ((it.type === 'key' || it.type === 'value') && isHKCU(it.target)) {
      try { results[i] = !!parseJSON(await runPSData(REMOVE_SCRIPT, [it]))[0]; } catch {}
      if (!results[i]) adminIdx.push(i);
    } else adminIdx.push(i);
  }
  if (adminIdx.length) {
    try {
      const out = parseJSON(await runAdminPS(REMOVE_SCRIPT, adminIdx.map((i) => items[i])));
      adminIdx.forEach((idx, j) => { results[idx] = !!out[j]; });
    } catch {}
  }
  return { results, backup };
}

// ---------- Mağaza ----------

async function listStore() {
  const script = `
  Get-AppxPackage | Where-Object { -not $_.IsFramework -and -not $_.NonRemovable -and $_.SignatureKind -ne 'System' -and -not $_.IsResourcePackage } |
    ForEach-Object { [pscustomobject]@{ name=[string]$_.Name; full=[string]$_.PackageFullName; publisher=([string]$_.Publisher -replace '^CN=([^,]+).*','$1'); version=[string]$_.Version; location=[string]$_.InstallLocation } } |
    ConvertTo-Json -Compress -Depth 2`;
  return parseJSON(await runPS(script));
}

// ---------- winget ----------

function wingetTable(text) {
  const lines = text.split(/\r?\n/).map((l) => l.split('\r').pop());
  const dash = lines.findIndex((l) => /^-{10,}\s*$/.test(l));
  if (dash < 1) return [];
  const header = lines[dash - 1];
  const cols = [];
  for (const m of header.matchAll(/\S+/g)) cols.push(m.index);
  const out = [];
  for (const l of lines.slice(dash + 1)) {
    if (!l.trim() || /^\d+\s/.test(l.trim()) && !l.includes('  ')) continue;
    const parts = cols.map((c, i) => l.slice(c, cols[i + 1]).trim());
    if (parts[1] && !/\s/.test(parts[1])) out.push(parts);
  }
  return out;
}

function winget(args, onData) {
  return new Promise((resolve) => {
    const p = spawn('winget', [...args, '--accept-source-agreements', '--disable-interactivity'], { windowsHide: true });
    let out = '';
    const h = (d) => { const t = d.toString('utf8'); out += t; if (onData) { const l = t.split('\r').pop().trim(); if (l) onData(l); } };
    p.stdout.on('data', h); p.stderr.on('data', h);
    p.on('close', (code) => resolve({ code, out }));
    p.on('error', (e) => resolve({ code: -1, out: e.message }));
  });
}

let win = null;

function register(ipcMain, ctx) {
  win = ctx.win;
  ipcMain.handle('prog:list', () => listPrograms());
  ipcMain.handle('prog:quiet-available', (_e, p) => !!quietCommand(p));
  ipcMain.handle('prog:uninstall', async (_e, p, opts = {}) => {
    if (!opts.skipConfirm) {
      const res = await dialog.showMessageBox(win(), {
        type: 'warning', buttons: ['Kaldır', 'Vazgeç'], defaultId: 1, cancelId: 1, title: 'Programı kaldır',
        message: `"${p.name}" kaldırılsın mı?`,
        detail: 'Programın kendi kaldırma sihirbazı açılacak. Ardından kalan dosya ve kayıtlar taranacak.',
      });
      if (res.response !== 0) return { cancelled: true };
    }
    let cmd = opts.quiet ? quietCommand(p) : null;
    if (!cmd) cmd = splitCommand(p.uninstall || p.quiet);
    if (/^[a-z]:\\/i.test(cmd.file) && !fs.existsSync(cmd.file)) return { missing: true };
    await startProcess(cmd.file, cmd.args, true);
    // bazı kaldırıcılar kendini kopyalayıp hemen çıkar: kaydın silinmesini kısa süre bekle
    for (let i = 0; i < 20; i++) {
      const still = await runPS(`Test-Path -LiteralPath ${q('Registry::' + p.key)}`).then((o) => o.trim() === 'True').catch(() => false);
      if (!still) return { ok: true, removed: true };
      await new Promise((r) => setTimeout(r, 1500));
    }
    return { ok: true, removed: false };
  });
  ipcMain.handle('prog:leftovers', (_e, p, opts) => findLeftovers(p, opts || {}));
  ipcMain.handle('prog:remove-leftovers', (_e, items, label) => removeLeftovers(items, label));
  ipcMain.handle('prog:open-folder', async (_e, dir) => { if (dir && fs.existsSync(dir)) { await shell.openPath(dir); return true; } return false; });
  ipcMain.handle('prog:reveal', (_e, p) => { if (fs.existsSync(p)) shell.showItemInFolder(p); });
  ipcMain.handle('prog:icon', async (_e, iconPath) => {
    try {
      let p = (iconPath || '').trim().replace(/^"|"$/g, '').replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '');
      p = p.replace(/%([^%]+)%/g, (_, v) => E[v] || '');
      if (!p || !fs.existsSync(p)) return null;
      const img = await app.getFileIcon(p, { size: 'normal' });
      return img.isEmpty() ? null : img.toDataURL();
    } catch { return null; }
  });
  ipcMain.handle('prog:export', async (_e, rows) => {
    const r = await dialog.showSaveDialog(win(), { title: 'Program listesini kaydet', defaultPath: 'Yuklu-Programlar.csv', filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }] });
    if (r.canceled || !r.filePath) return false;
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Ad', 'Yayıncı', 'Sürüm', 'Kurulum tarihi', 'Boyut (MB)', 'Kapsam', 'Konum'].map(esc).join(';')];
    for (const p of rows) lines.push([p.name, p.publisher, p.version, p.date, p.size ? (p.size / 1024).toFixed(1) : '', p.scope, p.location].map(esc).join(';'));
    fs.writeFileSync(r.filePath, '\ufeff' + lines.join('\r\n'), 'utf8');
    shell.showItemInFolder(r.filePath);
    return true;
  });

  ipcMain.handle('store:list', () => listStore());
  ipcMain.handle('store:uninstall', async (_e, pkg, opts = {}) => {
    if (!opts.skipConfirm) {
      const res = await dialog.showMessageBox(win(), { type: 'warning', buttons: ['Kaldır', 'Vazgeç'], defaultId: 1, cancelId: 1, title: 'Uygulamayı kaldır', message: `"${pkg.name}" kaldırılsın mı?` });
      if (res.response !== 0) return { cancelled: true };
    }
    await runPS(`Remove-AppxPackage -Package ${q(pkg.full)}`);
    return { ok: true };
  });

  ipcMain.handle('add:file', async (e, opts = {}) => {
    const r = await dialog.showOpenDialog(win(), { title: 'Kurulum dosyası seç', filters: [{ name: 'Kurulum dosyaları', extensions: ['exe', 'msi'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { cancelled: true };
    const f = r.filePaths[0];
    if (opts.trace) await tracer.begin((m) => e.sender.send('trace:progress', m));
    if (/\.msi$/i.test(f)) await startProcess('msiexec.exe', `/i "${f}"`, true);
    else await startProcess(f, '', true);
    let trace = null;
    if (opts.trace) trace = await tracer.finish(path.basename(f, path.extname(f)), (m) => e.sender.send('trace:progress', m));
    return { ok: true, file: path.basename(f), trace };
  });
  ipcMain.handle('winget:search', async (_e, qy) => {
    const r = await winget(['search', qy]);
    const items = wingetTable(r.out).map((p) => ({ name: p[0], id: p[1], version: p[2] || '', source: p[p.length - 1] || '' }));
    return { items, error: r.code !== 0 && !items.length && !/bulunamad|No package/i.test(r.out) ? r.out.trim().split('\n').pop() : null };
  });
  ipcMain.handle('winget:install', async (e, id, opts = {}) => {
    if (opts.trace) await tracer.begin((m) => e.sender.send('trace:progress', m));
    const r = await winget(['install', '--id', id, '-e', '--accept-package-agreements'], (t) => e.sender.send('winget:progress', { id, text: t }));
    let trace = null;
    if (opts.trace) trace = await tracer.finish(id, (m) => e.sender.send('trace:progress', m));
    return { ok: r.code === 0, code: r.code, trace };
  });
  ipcMain.handle('winget:upgrades', async () => {
    const r = await winget(['upgrade', '--include-unknown']);
    return wingetTable(r.out).filter((p) => p.length >= 4).map((p) => ({ name: p[0], id: p[1], version: p[2], available: p[3], source: p[4] || '' }));
  });
  ipcMain.handle('winget:upgrade', async (e, id) => {
    const r = await winget(['upgrade', '--id', id, '-e', '--accept-package-agreements', '--include-unknown'], (t) => e.sender.send('winget:progress', { id, text: t }));
    return { ok: r.code === 0, code: r.code };
  });
}

module.exports = { register, splitCommand, listPrograms, listStore };
