// Disk temizleme: C: sürücüsündeki gereksiz dosya kategorileri
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { shell } = require('electron');
const { expand, measure, remove } = require('./fsutil');
const { runPS, runAdminPS, runElevated, isAdmin } = require('./ps');

const E = process.env;
const L = E.LOCALAPPDATA, R = E.APPDATA, U = E.USERPROFILE, PD = E.ProgramData || 'C:\\ProgramData';
const W = E.SystemRoot || 'C:\\Windows';
let T = E.TEMP || path.join(L, 'Temp');
try { T = fs.realpathSync.native(T); } catch {}
const H = 3600 * 1000;

const chromium = (base) => [
  `${base}\\User Data\\*\\Cache\\*`,
  `${base}\\User Data\\*\\Code Cache\\*`,
  `${base}\\User Data\\*\\GPUCache\\*`,
  `${base}\\User Data\\*\\Service Worker\\CacheStorage\\*`,
  `${base}\\User Data\\ShaderCache\\*`,
  `${base}\\User Data\\GrShaderCache\\*`,
  `${base}\\User Data\\GraphiteDawnCache\\*`,
];

const CATS = [
  // --- Windows ---
  { id: 'utemp', group: 'Windows', name: 'Geçici dosyalar (kullanıcı)', def: true, minAge: 24 * H,
    desc: 'Programların bıraktığı geçici dosyalar. Son 24 saatte değişenler korunur.', paths: [`${T}\\*`] },
  { id: 'wtemp', group: 'Windows', name: 'Geçici dosyalar (Windows)', def: true, minAge: 24 * H, admin: true,
    desc: 'Windows ve servislerin geçici dosyaları. Son 24 saattekiler korunur.', paths: [`${W}\\Temp\\*`] },
  { id: 'wu', group: 'Windows', name: 'Windows Update indirmeleri', def: true, admin: true,
    desc: 'Kurulmuş güncellemelerin indirilen kurulum dosyaları. Gerekirse Windows yeniden indirir.',
    paths: [`${W}\\SoftwareDistribution\\Download\\*`] },
  { id: 'do', group: 'Windows', name: 'Teslim İyileştirme önbelleği', def: true, admin: true,
    desc: 'Güncellemeleri diğer bilgisayarlarla paylaşmak için tutulan dosyalar.',
    paths: [`${W}\\ServiceProfiles\\NetworkService\\AppData\\Local\\Microsoft\\Windows\\DeliveryOptimization\\Cache\\*`] },
  { id: 'wer', group: 'Windows', name: 'Hata raporları', def: true, admin: true,
    desc: 'Çöken programlar için oluşturulan Windows Hata Bildirimi raporları.',
    paths: [`${L}\\Microsoft\\Windows\\WER\\*`, `${PD}\\Microsoft\\Windows\\WER\\ReportArchive\\*`, `${PD}\\Microsoft\\Windows\\WER\\ReportQueue\\*`, `${PD}\\Microsoft\\Windows\\WER\\Temp\\*`] },
  { id: 'dumps', group: 'Windows', name: 'Bellek dökümleri', def: true, admin: true,
    desc: 'Mavi ekran ve program çökmesi sonrası yazılan döküm dosyaları. Hata ayıklamıyorsanız gereksiz.',
    paths: [`${W}\\MEMORY.DMP`, `${W}\\Minidump\\*`, `${W}\\LiveKernelReports\\*.dmp`, `${L}\\CrashDumps\\*`] },
  { id: 'logs', group: 'Windows', name: 'Windows günlük dosyaları', def: true, admin: true, minAge: 24 * H,
    desc: 'Kurulum ve bakım işlemlerinin eski günlükleri (CBS, DISM, Windows Update).',
    paths: [`${W}\\Logs\\CBS\\*.log`, `${W}\\Logs\\CBS\\*.cab`, `${W}\\Logs\\DISM\\*.log`, `${W}\\Logs\\WindowsUpdate\\*.etl`, `${W}\\Logs\\MoSetup\\*.log`, `${W}\\Panther\\*.log`] },
  { id: 'thumbs', group: 'Windows', name: 'Küçük resim önbelleği', def: true,
    desc: 'Klasörlerdeki resim/video önizlemeleri. Silinince gerektikçe yeniden oluşur.',
    paths: [`${L}\\Microsoft\\Windows\\Explorer\\thumbcache_*.db`] },
  { id: 'shader', group: 'Windows', name: 'Ekran kartı gölgelendirici önbelleği', def: false,
    desc: 'DirectX/NVIDIA/AMD/Intel derlenmiş gölgelendiricileri. Silinirse oyunlar ilk açılışta biraz yavaş yüklenir.',
    paths: [`${L}\\D3DSCache\\*`, `${L}\\NVIDIA\\DXCache\\*`, `${L}\\NVIDIA\\GLCache\\*`, `${L}\\AMD\\DxCache\\*`, `${L}\\AMD\\DxcCache\\*`, `${L}\\AMD\\VkCache\\*`, `${L}\\Intel\\ShaderCache\\*`] },
  { id: 'recycle', group: 'Windows', name: 'Geri Dönüşüm Kutusu', def: true, special: 'recycle',
    desc: 'Sildiğiniz ve Geri Dönüşüm Kutusu\'nda bekleyen dosyalar (tüm sürücüler).' },
  { id: 'winold', group: 'Windows', name: 'Önceki Windows kurulumu (Windows.old)', def: false, special: 'winold',
    desc: 'Windows yükseltmesinden kalan eski sistem. Silinince eski sürüme geri dönülemez. Windows Disk Temizleme ile silinir.',
    paths: ['C:\\Windows.old', 'C:\\$Windows.~BT', 'C:\\$Windows.~WS'] },
  { id: 'hiber', group: 'Windows', name: 'Hazırda bekletme dosyası (hiberfil.sys)', def: false, special: 'hiber',
    desc: 'RAM kadar yer kaplar. Silmek için hazırda bekletme ve Hızlı Başlangıç kapatılır (geri açmak: powercfg /h on).' },
  { id: 'winsxs', group: 'Windows', name: 'Bileşen deposu temizliği (WinSxS)', def: false, special: 'dism',
    desc: 'Eski güncelleme bileşenlerini DISM ile temizler. Birkaç dakika sürebilir; boyut önceden ölçülemez.' },

  // --- Tarayıcılar ---
  { id: 'chrome', group: 'Tarayıcılar', name: 'Google Chrome önbelleği', def: true, paths: chromium(`${L}\\Google\\Chrome`),
    desc: 'Web sayfası önbelleği. Şifreler, geçmiş ve çerezler silinmez. Chrome açıksa bazı dosyalar atlanır.' },
  { id: 'edge', group: 'Tarayıcılar', name: 'Microsoft Edge önbelleği', def: true, paths: chromium(`${L}\\Microsoft\\Edge`),
    desc: 'Web sayfası önbelleği. Şifreler, geçmiş ve çerezler silinmez.' },
  { id: 'brave', group: 'Tarayıcılar', name: 'Brave önbelleği', def: true, paths: chromium(`${L}\\BraveSoftware\\Brave-Browser`),
    desc: 'Web sayfası önbelleği.' },
  { id: 'opera', group: 'Tarayıcılar', name: 'Opera önbelleği', def: true,
    paths: [`${L}\\Opera Software\\*\\Cache\\*`, `${R}\\Opera Software\\*\\Code Cache\\*`, `${R}\\Opera Software\\*\\GPUCache\\*`],
    desc: 'Web sayfası önbelleği.' },
  { id: 'firefox', group: 'Tarayıcılar', name: 'Firefox önbelleği', def: true,
    paths: [`${L}\\Mozilla\\Firefox\\Profiles\\*\\cache2\\*`, `${L}\\Mozilla\\Firefox\\Profiles\\*\\startupCache\\*`],
    desc: 'Web sayfası önbelleği.' },

  // --- Uygulamalar ---
  { id: 'apps', group: 'Uygulamalar', name: 'Uygulama önbellekleri', def: true,
    desc: 'Discord, Teams, Spotify, Steam, VS Code, Zoom, WhatsApp gibi uygulamaların önbellekleri.',
    paths: [
      `${R}\\discord\\Cache\\*`, `${R}\\discord\\Code Cache\\*`, `${R}\\discord\\GPUCache\\*`,
      `${R}\\Microsoft\\Teams\\Cache\\*`, `${R}\\Microsoft\\Teams\\Service Worker\\CacheStorage\\*`, `${R}\\Microsoft\\Teams\\GPUCache\\*`,
      `${L}\\Packages\\MSTeams_8wekyb3d8bbwe\\LocalCache\\Microsoft\\MSTeams\\EBWebView\\*\\Cache\\*`,
      `${L}\\Spotify\\Data\\*`, `${L}\\Spotify\\Browser\\Cache\\*`,
      `${L}\\Steam\\htmlcache\\*`,
      `${R}\\Code\\Cache\\*`, `${R}\\Code\\CachedData\\*`, `${R}\\Code\\CachedExtensionVSIXs\\*`, `${R}\\Code\\GPUCache\\*`,
      `${R}\\Zoom\\data\\*.tmp`, `${L}\\Packages\\5319275A.WhatsAppDesktop_cv1g1gvanyjgm\\LocalCache\\*`,
      `${R}\\Slack\\Cache\\*`, `${R}\\Slack\\Code Cache\\*`,
    ] },
  { id: 'dev', group: 'Uygulamalar', name: 'Geliştirici önbellekleri', def: false,
    desc: 'npm, pip, yarn, NuGet, Electron indirme önbellekleri. Silinirse paketler gerektiğinde yeniden indirilir.',
    paths: [`${L}\\npm-cache\\*`, `${R}\\npm-cache\\*`, `${L}\\pip\\Cache\\*`, `${L}\\Yarn\\Cache\\*`, `${L}\\NuGet\\v3-cache\\*`,
      `${L}\\electron\\Cache\\*`, `${L}\\electron-builder\\Cache\\*`, `${L}\\ms-playwright\\*`, `${L}\\go-build\\*`] },
  { id: 'downloads', group: 'Uygulamalar', name: 'İndirilenler: eski kurulum dosyaları', def: false, minAge: 30 * 24 * H, toTrash: true,
    desc: 'İndirilenler klasöründe 30 günden eski .exe, .msi, .zip, .rar, .7z, .iso dosyaları. Geri Dönüşüm Kutusu\'na taşınır.',
    paths: ['exe', 'msi', 'zip', 'rar', '7z', 'iso'].map((x) => `${U}\\Downloads\\*.${x}`) },
];

const DRIVES = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').filter((d) => { try { return fs.existsSync(d + ':\\'); } catch { return false; } });

let sid = null;
function getSid() {
  if (sid) return Promise.resolve(sid);
  return new Promise((res) => execFile('whoami', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true }, (e, out) => {
    const m = (out || '').match(/"(S-1-[\d-]+)"/);
    res((sid = m ? m[1] : null));
  }));
}

async function scanCategory(c) {
  const result = { id: c.id, size: 0, count: 0, denied: false, locations: [], top: [], exists: true };
  if (c.special === 'hiber') {
    let size = 0;
    try { size = fs.statSync('C:\\hiberfil.sys').size; }
    catch { try { size = parseInt((await runPS("(Get-Item -Force 'C:\\hiberfil.sys' -EA Stop).Length")).trim(), 10) || 0; } catch {} }
    result.size = size; result.exists = size > 0;
    if (size) result.locations.push({ path: 'C:\\hiberfil.sys', size });
    return result;
  }
  if (c.special === 'dism') { result.size = -1; return result; }
  let paths = c.paths || [];
  if (c.special === 'recycle') {
    const s = await getSid();
    paths = s ? DRIVES.map((d) => `${d}:\\$Recycle.Bin\\${s}\\*`) : [];
  }
  const top = [];
  const byLoc = new Map();
  for (const pat of paths) {
    const items = await expand(pat);
    for (const it of items) {
      if (c.special === 'recycle' && /\\desktop\.ini$/i.test(it)) continue;
      const m = await measure(it, { minAgeMs: c.minAge || 0, top });
      result.size += m.size; result.count += m.count; if (c.admin) result.denied ||= m.denied;
      // konumu kalıbın sabit kısmına göre grupla
      const loc = pat.includes('*') ? path.dirname(it) : it;
      byLoc.set(loc, (byLoc.get(loc) || 0) + m.size);
    }
    if (!items.length && c.admin) {
      // klasör okunamıyorsa yönetici izni gerekiyor olabilir
      const base = pat.split('*')[0].replace(/\\$/, '');
      if (fs.existsSync(base)) { try { fs.readdirSync(base); } catch { result.denied = true; } }
    }
  }
  if (c.special === 'winold') result.exists = byLoc.size > 0;
  result.locations = [...byLoc].map(([p, size]) => ({ path: p, size })).filter((x) => x.size > 0).sort((a, b) => b.size - a.size);
  result.top = top.sort((a, b) => b.size - a.size).slice(0, 40);
  return result;
}

// Yönetici olarak silme (PowerShell): klasörlerdeki eski dosyaları ve boş klasörleri siler
const ADMIN_CLEAN = `
$freed = 0
foreach ($c in $PEK_DATA) {
  $cut = (Get-Date).AddMilliseconds(-[double]$c.minAge)
  foreach ($p in $c.paths) {
    $rootWild = (Split-Path $p -Leaf) -match '[*?]'
    foreach ($it in @(Get-Item -Path $p -Force -EA SilentlyContinue)) {
      if ($it.PSIsContainer) {
        Get-ChildItem -LiteralPath $it.FullName -Recurse -Force -File -EA SilentlyContinue | Where-Object { $_.LastWriteTime -lt $cut } | ForEach-Object {
          $s = $_.Length; try { Remove-Item -LiteralPath $_.FullName -Force -EA Stop; $freed += $s } catch {} }
        Get-ChildItem -LiteralPath $it.FullName -Recurse -Force -Directory -EA SilentlyContinue | Sort-Object { $_.FullName.Length } -Descending | ForEach-Object {
          Remove-Item -LiteralPath $_.FullName -Force -EA SilentlyContinue }
        if ($rootWild) { Remove-Item -LiteralPath $it.FullName -Force -EA SilentlyContinue }
      } elseif ($it.LastWriteTime -lt $cut) {
        $s = $it.Length; try { Remove-Item -LiteralPath $it.FullName -Force -EA Stop; $freed += $s } catch {}
      }
    }
  }
}
Write-Output "FREED=$freed"
`;

async function cleanCategories(ids, send) {
  const admin = await isAdmin();
  const cats = ids.map((id) => CATS.find((c) => c.id === id)).filter(Boolean);
  const report = [];
  const adminBatch = [];
  for (const c of cats) {
    send({ id: c.id, state: 'running' });
    let freed = 0, failed = 0, note = '';
    try {
      if (c.special === 'recycle') {
        const before = (await scanCategory(c)).size;
        await runPS('Clear-RecycleBin -Force -EA SilentlyContinue');
        freed = before - (await scanCategory(c)).size;
      } else if (c.special === 'hiber') {
        const before = (await scanCategory(c)).size;
        await runElevated('powercfg.exe', '/hibernate off');
        freed = before;
        note = 'Hazırda bekletme kapatıldı.';
      } else if (c.special === 'dism') {
        send({ id: c.id, state: 'running', note: 'DISM çalışıyor, birkaç dakika sürebilir…' });
        const code = await runElevated('dism.exe', '/Online /Cleanup-Image /StartComponentCleanup');
        note = code === 0 ? 'Bileşen deposu temizlendi.' : `DISM çıkış kodu: ${code}`;
      } else if (c.special === 'winold') {
        spawn('cleanmgr.exe', ['/d', 'C'], { detached: true, stdio: 'ignore' }).unref();
        note = 'Windows Disk Temizleme açıldı: "Önceki Windows yüklemeleri"ni işaretleyin.';
      } else if (c.admin && !admin) {
        adminBatch.push(c);
        continue;
      } else {
        for (const pat of c.paths) {
          for (const it of await expand(pat)) {
            if (c.toTrash) {
              try { const s = fs.statSync(it); if (Date.now() - s.mtimeMs >= (c.minAge || 0)) { await shell.trashItem(it); freed += s.size; } } catch { failed++; }
              continue;
            }
            const r = await remove(it, { minAgeMs: c.minAge || 0, removeRoot: /[*?]/.test(path.basename(pat)) });
            freed += r.freed; failed += r.failed;
          }
        }
      }
    } catch (e) { note = 'Hata: ' + e.message; }
    report.push({ id: c.id, freed, failed, note });
    send({ id: c.id, state: 'done', freed, failed, note });
  }
  if (adminBatch.length) {
    adminBatch.forEach((c) => send({ id: c.id, state: 'running', note: 'Yönetici izni bekleniyor…' }));
    try {
      const out = await runAdminPS(ADMIN_CLEAN, adminBatch.map((c) => ({ paths: c.paths, minAge: c.minAge || 0 })));
      const freed = parseInt((out.match(/FREED=(\d+)/) || [])[1] || '0', 10);
      adminBatch.forEach((c, i) => send({ id: c.id, state: 'done', freed: i === 0 ? freed : 0, failed: 0, note: i === 0 && adminBatch.length > 1 ? 'Yönetici kategorileri birlikte temizlendi.' : '' }));
      report.push({ id: 'admin', freed });
    } catch (e) {
      adminBatch.forEach((c) => send({ id: c.id, state: 'done', freed: 0, failed: 1, note: 'Yönetici izni verilmedi.' }));
    }
  }
  return report;
}

function register(ipcMain) {
  ipcMain.handle('clean:list', () => CATS.map(({ id, group, name, desc, def, admin, special, toTrash }) => ({ id, group, name, desc, def, admin, special, toTrash })));
  ipcMain.handle('clean:scan', (_e, id) => scanCategory(CATS.find((c) => c.id === id)));
  ipcMain.handle('clean:run', (e, ids) => cleanCategories(ids, (d) => e.sender.send('clean:progress', d)));
  ipcMain.handle('clean:drives', async () => {
    const out = [];
    for (const d of DRIVES) {
      try { const s = await fs.promises.statfs(d + ':\\'); out.push({ drive: d, total: s.blocks * s.bsize, free: s.bavail * s.bsize }); } catch {}
    }
    return out;
  });
}

module.exports = { register };
