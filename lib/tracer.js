// Kurulum izleme: kurulumdan önce ve sonra dosya/kayıt anlık görüntüsü alıp farkı kaydeder
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { app } = require('electron');
const { runPS, parseJSON } = require('./ps');

const E = process.env;
const ROOTS = () => [
  E.ProgramFiles, E['ProgramFiles(x86)'], E.ProgramData, E.LOCALAPPDATA, E.APPDATA,
  path.join(E.USERPROFILE, 'AppData', 'LocalLow'), path.join(E.USERPROFILE, 'Desktop'),
  path.join(E.PUBLIC || 'C:\\Users\\Public', 'Desktop'), path.join(E.USERPROFILE, 'Documents'),
].filter((r) => r && fs.existsSync(r));

// sürekli değişen, izlemeye katılmayacak yerler
const NOISE = new RegExp([
  '\\\\temp(\\\\|$)', '\\\\cache(\\\\|$)', '\\\\code cache', '\\\\gpucache', '\\\\cachestorage', '\\\\inetcache', '\\\\crashdumps',
  '\\\\appdata\\\\local\\\\packages\\\\', '\\\\appdata\\\\local\\\\microsoft\\\\windows\\\\', '\\\\appdata\\\\roaming\\\\microsoft\\\\windows\\\\recent',
  '\\\\user data\\\\', '\\\\d3dscache', '\\\\npm-cache', '\\\\programdata\\\\microsoft\\\\(windows|diagnosis|windows defender|search|network)',
  '\\\\programdata\\\\package cache', '\\\\appdata\\\\local\\\\microsoft\\\\(edge|onedrive|olk)', '\\\\appdata\\\\local\\\\claude', '\\\\appdata\\\\roaming\\\\claude',
  'program ekle kald', 'program-ekle-kaldir', '\\\\electron\\\\', '\\\\nvidia corporation\\\\', '\\\\appdata\\\\local\\\\connecteddevicesplatform',
].join('|'), 'i');

async function walk(roots, onProgress) {
  const set = new Set();
  let n = 0, last = Date.now();
  for (const r of roots) {
    const stack = [r];
    while (stack.length) {
      const dir = stack.pop();
      let ents;
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (e.isSymbolicLink()) continue;
        const p = path.join(dir, e.name);
        if (NOISE.test(p)) continue;
        set.add(p);
        n++;
        if (e.isDirectory()) stack.push(p);
      }
      if (onProgress && Date.now() - last > 400) { last = Date.now(); onProgress({ phase: 'files', count: n, current: dir }); }
    }
  }
  return set;
}

const REG_SCRIPT = `
$keys = New-Object System.Collections.Generic.List[string]
foreach ($r in 'HKCU:\\SOFTWARE','HKLM:\\SOFTWARE','HKLM:\\SOFTWARE\\WOW6432Node') {
  foreach ($k in Get-ChildItem $r -EA SilentlyContinue) {
    if ($k.PSChildName -in 'Classes','Microsoft','WOW6432Node','Policies') { continue }
    $keys.Add($k.Name)
    foreach ($s in Get-ChildItem $k.PSPath -EA SilentlyContinue) { $keys.Add($s.Name) }
  }
}
foreach ($r in 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\SOFTWARE\\Classes','HKLM:\\SOFTWARE\\Classes\\CLSID','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths','HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths') {
  foreach ($k in Get-ChildItem $r -EA SilentlyContinue) { $keys.Add($k.Name) }
}
$uninst = @(foreach ($r in 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*') {
  Get-ItemProperty $r -EA SilentlyContinue | Where-Object DisplayName | ForEach-Object { [pscustomobject]@{ key=($_.PSPath -replace '^.*::',''); name=[string]$_.DisplayName } } })
$run = @(foreach ($r in 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run') {
  $i = Get-Item $r -EA SilentlyContinue; if ($i) { foreach ($v in $i.GetValueNames()) { [pscustomobject]@{ key=$i.Name; name=$v } } } })
$svc = @(Get-Service -EA SilentlyContinue | ForEach-Object Name)
$tasks = @(Get-ScheduledTask -EA SilentlyContinue | ForEach-Object { $_.TaskPath + $_.TaskName })
[pscustomobject]@{ keys=$keys; uninst=$uninst; run=$run; svc=$svc; tasks=$tasks } | ConvertTo-Json -Compress -Depth 3
`;

async function snapshot(onProgress) {
  onProgress && onProgress({ phase: 'files', count: 0 });
  const files = await walk(ROOTS(), onProgress);
  onProgress && onProgress({ phase: 'registry' });
  const reg = parseJSON(await runPS(REG_SCRIPT, {}, 300000))[0] || {};
  return { files, reg };
}

let before = null;

async function begin(onProgress) {
  before = await snapshot(onProgress);
  onProgress && onProgress({ phase: 'ready' });
  return true;
}

// yeni öğelerden sadece en üstteki yeni olanları tut
function topMost(list) {
  const sorted = [...list].sort((a, b) => a.length - b.length);
  const out = [];
  const set = new Set();
  for (const p of sorted) {
    const parts = p.split('\\');
    let covered = false;
    for (let i = parts.length - 1; i > 0; i--) if (set.has(parts.slice(0, i).join('\\').toLowerCase())) { covered = true; break; }
    if (!covered) { out.push(p); set.add(p.toLowerCase()); }
  }
  return out;
}

const dir = () => { const d = path.join(app.getPath('userData'), 'traces'); fs.mkdirSync(d, { recursive: true }); return d; };

async function finish(label, onProgress) {
  if (!before) return null;
  onProgress && onProgress({ phase: 'after' });
  const after = await snapshot(onProgress);
  const b = before; before = null;
  const newFiles = topMost([...after.files].filter((p) => !b.files.has(p)));
  const setOf = (a) => new Set((a || []).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)).toLowerCase()));
  const bk = setOf(b.reg.keys), bu = setOf((b.reg.uninst || []).map((u) => u.key)), br = setOf(b.reg.run), bs = setOf(b.reg.svc), bt = setOf(b.reg.tasks);
  const newKeys = topMost((after.reg.keys || []).filter((k) => !bk.has(k.toLowerCase())));
  const newUninst = (after.reg.uninst || []).filter((u) => !bu.has(u.key.toLowerCase()));
  const newRun = (after.reg.run || []).filter((r) => !br.has(JSON.stringify(r).toLowerCase()));
  const newSvc = (after.reg.svc || []).filter((s) => !bs.has(s.toLowerCase()));
  const newTasks = (after.reg.tasks || []).filter((t) => !bt.has(t.toLowerCase()));
  const trace = {
    id: Date.now().toString(36),
    name: newUninst[0] ? newUninst[0].name : label,
    label, date: new Date().toISOString(),
    uninstallKeys: newUninst.map((u) => u.key), names: newUninst.map((u) => u.name),
    files: newFiles, keys: newKeys, run: newRun, services: newSvc, tasks: newTasks,
  };
  onProgress && onProgress({ phase: 'done' });
  if (!newFiles.length && !newKeys.length && !newUninst.length) return { ...trace, empty: true };
  fs.writeFileSync(path.join(dir(), trace.id + '.json'), JSON.stringify(trace, null, 1), 'utf8');
  return trace;
}

function listTraces() {
  try {
    return fs.readdirSync(dir()).filter((f) => f.endsWith('.json')).map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8')); } catch { return null; }
    }).filter(Boolean).sort((a, b) => b.date.localeCompare(a.date));
  } catch { return []; }
}

function findTrace(p, traces = listTraces()) {
  const key = (p.key || '').toLowerCase();
  const name = (p.name || '').toLowerCase();
  return traces.find((t) => (t.uninstallKeys || []).some((k) => k.toLowerCase() === key) || (t.names || []).some((n) => n.toLowerCase() === name)) || null;
}

function register(ipcMain) {
  ipcMain.handle('trace:begin', (e) => begin((m) => e.sender.send('trace:progress', m)));
  ipcMain.handle('trace:finish', (e, label) => finish(label || 'Elle izlenen kurulum', (m) => e.sender.send('trace:progress', m)));
  ipcMain.handle('trace:cancel', () => { before = null; return true; });
  ipcMain.handle('trace:active', () => !!before);
  ipcMain.handle('trace:list', () => listTraces().map((t) => ({ id: t.id, name: t.name, label: t.label, date: t.date, files: t.files.length, keys: t.keys.length, services: t.services.length, tasks: t.tasks.length, run: t.run.length })));
  ipcMain.handle('trace:get', (_e, id) => listTraces().find((t) => t.id === id) || null);
  ipcMain.handle('trace:delete', (_e, id) => { try { fs.unlinkSync(path.join(dir(), id + '.json')); return true; } catch { return false; } });
}

module.exports = { register, begin, finish, listTraces, findTrace };
