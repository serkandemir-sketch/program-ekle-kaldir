// Bakım: başlangıç programları, tarayıcı eklentileri, Windows debloat ve gizlilik ayarları
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { shell } = require('electron');
const { runPS, runPSData, runAdminPS, parseJSON, q } = require('./ps');
const { backupKeys } = require('./backup');

const E = process.env;

// ---------- başlangıç ----------

const STARTUP_LIST = `
$appr = @{
  'HKCU|Run'='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
  'HKLM|Run'='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
  'HKLM|Run32'='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32'
  'HKCU|Folder'='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'
  'HKLM|Folder'='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'
}
function St($ak, $name) { $i = Get-Item $appr[$ak] -EA SilentlyContinue; if (-not $i) { return $true }; $v = $i.GetValue($name); if ($v -is [byte[]] -and $v.Length) { return (($v[0] -band 1) -eq 0) }; $true }
$out = @()
foreach ($e in @(@{k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; a='HKCU|Run'; s='Bu kullanıcı'},
                 @{k='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; a='HKLM|Run'; s='Tüm kullanıcılar'},
                 @{k='HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'; a='HKLM|Run32'; s='Tüm kullanıcılar (32-bit)'})) {
  $i = Get-Item $e.k -EA SilentlyContinue; if (-not $i) { continue }
  foreach ($v in $i.GetValueNames()) { if (-not $v) { continue }
    $out += [pscustomobject]@{ kind='reg'; name=$v; cmd=[string]$i.GetValue($v); key=$i.Name; approved=$e.a; scope=$e.s; enabled=(St $e.a $v) } }
}
foreach ($e in @(@{d=[Environment]::GetFolderPath('Startup'); a='HKCU|Folder'; s='Bu kullanıcı (Başlangıç klasörü)'},
                 @{d=[Environment]::GetFolderPath('CommonStartup'); a='HKLM|Folder'; s='Tüm kullanıcılar (Başlangıç klasörü)'})) {
  foreach ($f in Get-ChildItem -LiteralPath $e.d -File -EA SilentlyContinue | Where-Object Name -ne 'desktop.ini') {
    $t = ''; if ($f.Extension -eq '.lnk') { try { $t = (New-Object -ComObject WScript.Shell).CreateShortcut($f.FullName).TargetPath } catch {} }
    $out += [pscustomobject]@{ kind='folder'; name=$f.Name; cmd=$(if ($t) { $t } else { $f.FullName }); file=$f.FullName; approved=$e.a; scope=$e.s; enabled=(St $e.a $f.Name) }
  }
}
foreach ($t in Get-ScheduledTask -EA SilentlyContinue | Where-Object { $_.TaskPath -notlike '\\Microsoft\\*' -and ($_.Triggers | Where-Object { $_.CimClass.CimClassName -in 'MSFT_TaskLogonTrigger','MSFT_TaskBootTrigger' }) }) {
  $a = ($t.Actions | Select-Object -First 1)
  $out += [pscustomobject]@{ kind='task'; name=$t.TaskName; path=$t.TaskPath; cmd=("$($a.Execute) $($a.Arguments)").Trim(); scope='Zamanlanmış görev'; enabled=($t.State -ne 'Disabled') }
}
@($out) | ConvertTo-Json -Compress
`;

const STARTUP_SET = `
$i = $PEK_DATA
$map = @{ 'HKCU|Run'='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'; 'HKLM|Run'='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'; 'HKLM|Run32'='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32'; 'HKCU|Folder'='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'; 'HKLM|Folder'='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder' }
if ($i.kind -eq 'task') {
  if ($i.enable) { Enable-ScheduledTask -TaskPath $i.path -TaskName $i.name -EA Stop | Out-Null } else { Disable-ScheduledTask -TaskPath $i.path -TaskName $i.name -EA Stop | Out-Null }
} else {
  $k = $map[$i.approved]; if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }
  if ($i.enable) { $b = [byte[]](2,0,0,0,0,0,0,0,0,0,0,0) } else { $b = [byte[]](3,0,0,0) + [BitConverter]::GetBytes([DateTime]::Now.ToFileTime()) }
  Set-ItemProperty -LiteralPath $k -Name $i.name -Value $b -Type Binary -EA Stop
}
'ok'
`;

const needsAdmin = (it) => it.kind === 'task' || /^HKLM/.test(it.approved || '');

// ---------- tarayıcı eklentileri ----------

const BROWSERS = [
  { id: 'chrome', name: 'Chrome', dir: path.join(E.LOCALAPPDATA, 'Google', 'Chrome', 'User Data'), exe: 'chrome.exe', url: 'chrome://extensions/?id=', policy: 'Google\\Chrome' },
  { id: 'edge', name: 'Edge', dir: path.join(E.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data'), exe: 'msedge.exe', url: 'edge://extensions/?id=', policy: 'Microsoft\\Edge' },
  { id: 'brave', name: 'Brave', dir: path.join(E.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data'), exe: 'brave.exe', url: 'brave://extensions/?id=', policy: 'BraveSoftware\\Brave' },
];

function readJSON(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } }

function msg(extDir, manifest, s) {
  const m = /^__MSG_(.+)__$/.exec(s || '');
  if (!m) return s;
  const locs = [manifest.default_locale, 'tr', 'en', 'en_US'].filter(Boolean);
  for (const l of locs) {
    const j = readJSON(path.join(extDir, '_locales', l, 'messages.json'));
    if (!j) continue;
    const k = Object.keys(j).find((x) => x.toLowerCase() === m[1].toLowerCase());
    if (k) return j[k].message;
  }
  return s;
}

async function forcedPolicies() {
  const out = await runPS(`@(foreach ($h in 'HKLM','HKCU') { foreach ($b in ${BROWSERS.map((b) => q(b.policy)).join(',')}) {
    $p = "$($h):\\SOFTWARE\\Policies\\$b\\ExtensionInstallForcelist"; $i = Get-Item $p -EA SilentlyContinue
    if ($i) { foreach ($v in $i.GetValueNames()) { [pscustomobject]@{ key=$i.Name; value=$v; data=[string]$i.GetValue($v); browser=$b } } } } }) | ConvertTo-Json -Compress`).catch(() => '');
  return parseJSON(out);
}

async function listExtensions() {
  const forced = await forcedPolicies();
  const res = [];
  for (const b of BROWSERS) {
    if (!fs.existsSync(b.dir)) continue;
    const profiles = fs.readdirSync(b.dir).filter((d) => d === 'Default' || /^Profile \d+$/.test(d));
    const local = readJSON(path.join(b.dir, 'Local State')) || {};
    const pnames = (local.profile && local.profile.info_cache) || {};
    for (const prof of profiles) {
      const pdir = path.join(b.dir, prof);
      const prefs = readJSON(path.join(pdir, 'Secure Preferences')) || {};
      const prefs2 = readJSON(path.join(pdir, 'Preferences')) || {};
      const settings = { ...((prefs2.extensions || {}).settings || {}), ...((prefs.extensions || {}).settings || {}) };
      const extRoot = path.join(pdir, 'Extensions');
      let ids = [];
      try { ids = fs.readdirSync(extRoot); } catch {}
      const unpacked = Object.entries(settings).filter(([, s]) => s && s.location === 4).map(([id]) => id);
      for (const id of new Set([...ids, ...unpacked])) {
        const s = settings[id] || {};
        if ([5, 10].includes(s.location)) continue; // yerleşik bileşen
        let extDir = s.location === 4 ? s.path : null;
        if (!extDir) {
          try { const vers = fs.readdirSync(path.join(extRoot, id)).sort(); extDir = path.join(extRoot, id, vers[vers.length - 1]); } catch { continue; }
        }
        const man = readJSON(path.join(extDir, 'manifest.json'));
        if (!man) continue;
        const name = msg(extDir, man, man.name);
        const perms = [...(man.permissions || []), ...(man.host_permissions || [])].map(String);
        const broad = perms.some((p) => /<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\//.test(p));
        const isForced = forced.find((f) => f.data.split(';')[0] === id);
        res.push({
          browser: b.id, browserName: b.name, profile: prof, profileName: (pnames[prof] || {}).name || prof,
          id, name, version: man.version, desc: msg(extDir, man, man.description || ''),
          enabled: s.state !== 0 && !(s.disable_reasons && (Array.isArray(s.disable_reasons) ? s.disable_reasons.length : s.disable_reasons)),
          store: s.from_webstore !== false && s.location !== 4 && !(man.update_url && !/google\.com|microsoft\.com|edge\.microsoft/.test(man.update_url)),
          unpacked: s.location === 4, forced: !!isForced, forcedKey: isForced ? isForced.key : null, forcedValue: isForced ? isForced.value : null,
          broad, dir: extDir,
        });
      }
    }
  }
  // politika ile zorlanan ama yüklü görünmeyenler
  for (const f of forced) {
    const id = f.data.split(';')[0];
    if (!res.some((r) => r.id === id)) res.push({ browser: '', browserName: f.browser, profile: '', profileName: '', id, name: id, version: '', desc: 'Kayıt defteri politikasıyla zorla yükleniyor', enabled: true, store: false, forced: true, forcedKey: f.key, forcedValue: f.value, broad: false });
  }
  return res;
}

function browserRunning(exe) {
  return new Promise((res) => execFile('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/NH'], { windowsHide: true }, (e, out) => res((out || '').toLowerCase().includes(exe))));
}

function findBrowserExe(b) {
  const cands = {
    chrome: [path.join(E.ProgramFiles, 'Google\\Chrome\\Application\\chrome.exe'), path.join(E['ProgramFiles(x86)'] || '', 'Google\\Chrome\\Application\\chrome.exe'), path.join(E.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe')],
    edge: [path.join(E['ProgramFiles(x86)'] || '', 'Microsoft\\Edge\\Application\\msedge.exe'), path.join(E.ProgramFiles, 'Microsoft\\Edge\\Application\\msedge.exe')],
    brave: [path.join(E.ProgramFiles, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'), path.join(E.LOCALAPPDATA, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')],
  }[b.id] || [];
  return cands.find((c) => c && fs.existsSync(c));
}

// ---------- debloat ----------

const BLOAT = [
  ['Microsoft.BingNews', 'Haberler', true], ['Microsoft.BingWeather', 'Hava Durumu', false], ['Microsoft.BingSearch', 'Bing Arama', true],
  ['Microsoft.GetHelp', 'Yardım Alın', true], ['Microsoft.Getstarted', 'İpuçları / Başlarken', true],
  ['Microsoft.MicrosoftSolitaireCollection', 'Solitaire & Casual Games', true], ['Microsoft.People', 'Kişiler', true],
  ['Microsoft.WindowsFeedbackHub', 'Geri Bildirim Merkezi', true], ['Microsoft.ZuneVideo', 'Filmler ve TV', true], ['Microsoft.ZuneMusic', 'Medya Oynatıcı / Groove', false],
  ['Microsoft.YourPhone', 'Telefon Bağlantısı', false], ['Clipchamp.Clipchamp', 'Clipchamp video düzenleyici', true],
  ['Microsoft.MicrosoftOfficeHub', 'Microsoft 365 (Office) tanıtım uygulaması', true], ['Microsoft.Todos', 'Microsoft To Do', false],
  ['Microsoft.PowerAutomateDesktop', 'Power Automate', true], ['Microsoft.WindowsMaps', 'Haritalar', true], ['Microsoft.549981C3F5F10', 'Cortana', true],
  ['Microsoft.Copilot', 'Copilot', false], ['Microsoft.Windows.DevHome', 'Dev Home', true], ['MicrosoftCorporationII.QuickAssist', 'Hızlı Yardım', false],
  ['Microsoft.MixedReality.Portal', 'Karma Gerçeklik Portalı', true], ['Microsoft.SkypeApp', 'Skype', true], ['MSTeams', 'Microsoft Teams (ücretsiz)', false],
  ['Microsoft.OutlookForWindows', 'Yeni Outlook', false], ['Microsoft.Microsoft3DViewer', '3D Görüntüleyici', true], ['Microsoft.MSPaint', 'Paint 3D', true],
  ['Microsoft.Office.OneNote', 'OneNote (Mağaza)', false], ['Microsoft.WindowsSoundRecorder', 'Ses Kaydedici', false], ['Microsoft.WindowsAlarms', 'Saat ve Alarmlar', false],
  ['Microsoft.XboxApp', 'Xbox Konsol Yardımcısı', false], ['Microsoft.GamingApp', 'Xbox', false], ['Microsoft.Xbox.TCUI', 'Xbox TCUI', false],
  ['Microsoft.XboxGamingOverlay', 'Xbox Game Bar', false], ['Microsoft.MicrosoftStickyNotes', 'Yapışkan Notlar', false],
  ['Microsoft.WindowsCamera', 'Kamera', false], ['Microsoft.Windows.Photos', 'Fotoğraflar', false], ['Microsoft.MicrosoftFamily', 'Microsoft Family', true],
  ['Microsoft.BingFinance', 'Finans', true], ['Microsoft.BingSports', 'Spor', true], ['king.com.CandyCrushSaga', 'Candy Crush', true],
  ['SpotifyAB.SpotifyMusic', 'Spotify (önyüklü)', false], ['Disney.37853FC22B2CE', 'Disney+', true], ['Microsoft.Windows.Ai.Copilot.Provider', 'Copilot sağlayıcı', false],
];

// gizlilik/reklam ayarları: on = önerilen (kapalı/temiz) değer, off = varsayılana dönüş (null = sil)
const PRIVACY = [
  { id: 'adid', name: 'Reklam kimliğini kapat', desc: 'Uygulamaların size özel reklam göstermek için kullandığı kimlik.',
    sets: [['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo', 'Enabled', 0, 1]] },
  { id: 'start', name: 'Başlat menüsü önerilerini ve reklamlarını kapat', desc: 'Başlat\'taki önerilen uygulamalar, ipuçları ve "sessizce yüklenen" uygulamalar.',
    sets: [['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', 'SubscribedContent-338388Enabled', 0, 1],
      ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', 'SystemPaneSuggestionsEnabled', 0, 1],
      ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', 'SilentInstalledAppsEnabled', 0, 1],
      ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', 'SubscribedContent-338389Enabled', 0, 1],
      ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', 'Start_IrisRecommendations', 0, 1]] },
  { id: 'lock', name: 'Kilit ekranı ipuçlarını kapat', desc: 'Kilit ekranında eğlenceli bilgiler, ipuçları ve reklamlar.',
    sets: [['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', 'RotatingLockScreenOverlayEnabled', 0, 1],
      ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', 'SubscribedContent-338387Enabled', 0, 1]] },
  { id: 'bing', name: 'Başlat aramasında Bing web sonuçlarını kapat', desc: 'Başlat\'ta yazdıklarınız internette aranmaz, sadece bilgisayarda aranır.',
    sets: [['HKCU:\\Software\\Policies\\Microsoft\\Windows\\Explorer', 'DisableSearchBoxSuggestions', 1, null]] },
  { id: 'tailored', name: 'Uyarlanmış deneyimleri kapat', desc: 'Tanılama verilerine göre kişiselleştirilmiş ipuçları ve reklamlar.',
    sets: [['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Privacy', 'TailoredExperiencesWithDiagnosticDataEnabled', 0, 1]] },
  { id: 'tips', name: 'Windows ipucu bildirimlerini kapat', desc: '"Windows\'tan en iyi şekilde yararlanın" gibi ayarlar ekranları ve bildirimler.',
    sets: [['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\UserProfileEngagement', 'ScoobeSystemSettingEnabled', 0, null],
      ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', 'SubscribedContent-310093Enabled', 0, 1]] },
  { id: 'telemetry', name: 'Telemetriyi en aza indir', admin: true, desc: 'Tanılama verisini en düşük seviyeye çeker ve telemetri servisini (DiagTrack) kapatır.',
    sets: [['HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\DataCollection', 'AllowTelemetry', 0, null]], service: 'DiagTrack' },
  { id: 'activity', name: 'Etkinlik geçmişini kapat', admin: true, desc: 'Açtığınız uygulama ve dosyaların geçmişinin toplanması.',
    sets: [['HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\System', 'PublishUserActivities', 0, null], ['HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\System', 'EnableActivityFeed', 0, null]] },
  { id: 'widgets', name: 'Pencere öğelerini (haber akışı) kapat', admin: true, desc: 'Görev çubuğundaki haber/hava durumu pencere öğeleri.',
    sets: [['HKLM:\\SOFTWARE\\Policies\\Microsoft\\Dsh', 'AllowNewsAndInterests', 0, null]] },
  { id: 'copilot', name: 'Windows Copilot\'u kapat', desc: 'Görev çubuğundaki Copilot düğmesi ve kısayolu.',
    sets: [['HKCU:\\Software\\Policies\\Microsoft\\Windows\\WindowsCopilot', 'TurnOffWindowsCopilot', 1, null],
      ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', 'ShowCopilotButton', 0, null]] },
];

const PRIV_READ = `
@(foreach ($t in $PEK_DATA) { $on = $true
  foreach ($s in $t.sets) { $i = Get-ItemProperty -LiteralPath $s[0] -Name $s[1] -EA SilentlyContinue; if (-not $i -or [int]$i.($s[1]) -ne [int]$s[2]) { $on = $false } }
  if ($t.service) { $sv = Get-Service $t.service -EA SilentlyContinue; if ($sv -and $sv.StartType -ne 'Disabled') { $on = $false } }
  $on }) | ConvertTo-Json -Compress
`;
const PRIV_WRITE = `
foreach ($t in $PEK_DATA) {
  foreach ($s in $t.sets) {
    if ($t.enable) { if (-not (Test-Path $s[0])) { New-Item -Path $s[0] -Force | Out-Null }; Set-ItemProperty -LiteralPath $s[0] -Name $s[1] -Value ([int]$s[2]) -Type DWord -Force }
    elseif ($null -eq $s[3]) { Remove-ItemProperty -LiteralPath $s[0] -Name $s[1] -Force -EA SilentlyContinue }
    else { if (-not (Test-Path $s[0])) { New-Item -Path $s[0] -Force | Out-Null }; Set-ItemProperty -LiteralPath $s[0] -Name $s[1] -Value ([int]$s[3]) -Type DWord -Force }
  }
  if ($t.service) { if ($t.enable) { Stop-Service $t.service -Force -EA SilentlyContinue; Set-Service $t.service -StartupType Disabled -EA SilentlyContinue } else { Set-Service $t.service -StartupType Automatic -EA SilentlyContinue; Start-Service $t.service -EA SilentlyContinue } }
}
'ok'
`;

function register(ipcMain) {
  ipcMain.handle('st:list', async () => parseJSON(await runPS(STARTUP_LIST, {}, 90000)));
  ipcMain.handle('st:set', async (_e, it, enable) => {
    const data = { kind: it.kind, name: it.name, path: it.path, approved: it.approved, enable };
    if (needsAdmin(it)) await runAdminPS(STARTUP_SET, data); else await runPSData(STARTUP_SET, data);
    return true;
  });
  ipcMain.handle('st:delete', async (_e, it) => {
    if (it.kind === 'folder') { await shell.trashItem(it.file); return true; }
    if (it.kind === 'reg') {
      await backupKeys([it.key], 'baslangic-' + it.name);
      const s = `Remove-ItemProperty -LiteralPath ${q('Registry::' + it.key)} -Name ${q(it.name)} -Force -EA Stop; 'ok'`;
      if (/^HKEY_CURRENT_USER/i.test(it.key)) await runPS(s); else await runAdminPS(s);
      return true;
    }
    if (it.kind === 'task') { await runAdminPS(`Unregister-ScheduledTask -TaskPath ${q(it.path)} -TaskName ${q(it.name)} -Confirm:$false; 'ok'`); return true; }
    return false;
  });

  ipcMain.handle('ext:list', () => listExtensions());
  ipcMain.handle('ext:open', async (_e, x) => {
    const b = BROWSERS.find((y) => y.id === x.browser);
    const exe = b && findBrowserExe(b);
    if (!exe) return { error: 'Tarayıcı bulunamadı.' };
    spawn(exe, [`--profile-directory=${x.profile}`, b.url + x.id], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  });
  ipcMain.handle('ext:remove-policy', async (_e, x) => {
    await backupKeys([x.forcedKey], 'eklenti-politika');
    const s = `Remove-ItemProperty -LiteralPath ${q('Registry::' + x.forcedKey)} -Name ${q(x.forcedValue)} -Force -EA Stop; 'ok'`;
    if (/^HKEY_CURRENT_USER/i.test(x.forcedKey)) await runPS(s); else await runAdminPS(s);
    return true;
  });
  ipcMain.handle('ext:remove-files', async (_e, x) => {
    const b = BROWSERS.find((y) => y.id === x.browser);
    if (b && await browserRunning(b.exe)) return { error: `${b.name} açık. Önce tarayıcıyı tamamen kapatın.` };
    if (x.unpacked) return { error: 'Paketlenmemiş eklenti: tarayıcının eklentiler sayfasından kaldırın.' };
    const extFolder = path.dirname(x.dir);
    if (!/\\Extensions\\[a-p]{32}$/.test(extFolder)) return { error: 'Eklenti klasörü doğrulanamadı.' };
    await shell.trashItem(extFolder);
    return { ok: true };
  });

  ipcMain.handle('bloat:list', async () => {
    const out = await runPS(`@(Get-AppxPackage | Select-Object Name, PackageFullName) | ConvertTo-Json -Compress`);
    const inst = parseJSON(out);
    return BLOAT.map(([id, name, rec]) => {
      const p = inst.find((x) => x.Name === id);
      return p ? { id, name, recommended: rec, full: p.PackageFullName } : null;
    }).filter(Boolean);
  });
  ipcMain.handle('bloat:remove', async (_e, items, allUsers) => {
    const results = [];
    for (const it of items) {
      try {
        await runPS(`Remove-AppxPackage -Package ${q(it.full)} -EA Stop`);
        results.push(true);
      } catch { results.push(false); }
    }
    if (allUsers) {
      try {
        await runAdminPS(`foreach ($n in $PEK_DATA) { Get-AppxProvisionedPackage -Online | Where-Object DisplayName -eq $n | Remove-AppxProvisionedPackage -Online -EA SilentlyContinue | Out-Null }; 'ok'`, items.map((i) => i.id));
      } catch {}
    }
    return results;
  });

  ipcMain.handle('priv:list', async () => {
    const states = parseJSON(await runPSData(PRIV_READ, PRIVACY));
    return PRIVACY.map((p, i) => ({ id: p.id, name: p.name, desc: p.desc, admin: !!p.admin, on: !!states[i] }));
  });
  ipcMain.handle('priv:set', async (_e, id, enable) => {
    const p = PRIVACY.find((x) => x.id === id);
    const data = [{ ...p, enable }];
    if (p.admin) await runAdminPS(PRIV_WRITE, data); else await runPSData(PRIV_WRITE, data);
    return true;
  });
}

module.exports = { register };
