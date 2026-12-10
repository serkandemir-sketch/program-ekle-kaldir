// Kayıt defteri temizleyici: sadece var olmayan dosya/klasörlere işaret eden güvenli kategoriler.
// Silmeden önce her anahtar .reg dosyasına yedeklenir.
const { runPS, runPSData, runAdminPS, parseJSON } = require('./ps');
const { backupKeys } = require('./backup');

const CATS = {
  uninstall: 'Geçersiz kaldırma kayıtları',
  apppaths: 'Geçersiz uygulama yolları (App Paths)',
  run: 'Başlangıçta eksik programlar',
  shareddll: 'Eksik paylaşılan DLL kayıtları',
  muicache: 'Eksik programların MUI önbelleği',
  compat: 'Uyumluluk Yardımcısı geçmişi (eksik programlar)',
  folders: 'Eksik kurulum klasörü kayıtları',
};

const SCAN = `
$drives = @{}; foreach ($d in [IO.DriveInfo]::GetDrives()) { if ($d.IsReady) { $drives[$d.Name.Substring(0,1).ToUpper()] = $true } }
function P($s) {
  if (-not $s) { return $null }
  $s = [Environment]::ExpandEnvironmentVariables([string]$s).Trim()
  if ($s.StartsWith('"')) { $e = $s.IndexOf('"', 1); if ($e -gt 0) { $s = $s.Substring(1, $e - 1) } }
  else { $m = [regex]::Match($s, '^(.*?\\.(exe|dll|cmd|bat|com|lnk|cpl|ocx|sys|scr|msc))(\\s|,|$)', 'IgnoreCase'); if ($m.Success) { $s = $m.Groups[1].Value } }
  if ($s -notmatch '^[a-zA-Z]:\\\\') { return $null }
  if (-not $drives[$s.Substring(0,1).ToUpper()]) { return $null }   # sürücü takılı değilse dokunma
  if ($s -match '\\\\WindowsApps\\\\') { return $null }
  if ($s.StartsWith($env:SystemRoot + '\\', 'OrdinalIgnoreCase')) { return $null }   # Windows klasörüne asla dokunma
  $s
}
function Missing($p) { $p -and -not (Test-Path -LiteralPath $p) }
$out = New-Object System.Collections.Generic.List[object]
function Add($cat, $key, $value, $path, $label) { $out.Add([pscustomobject]@{ cat=[string]$cat; key=[string]$key; value=$(if ($null -eq $value) { $null } else { [string]$value }); path=[string]$path; label=[string]$label }) }

# 1) kaldırma kayıtları: kaldırıcı dosyası ve kurulum klasörü yok
foreach ($r in 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall') {
  foreach ($k in Get-ChildItem $r -EA SilentlyContinue) {
    $p = Get-ItemProperty $k.PSPath -EA SilentlyContinue
    if (-not $p.DisplayName -or -not $p.UninstallString) { continue }
    if ([string]$p.UninstallString -match 'msiexec' -or $p.WindowsInstaller -eq 1) { continue }
    $u = P $p.UninstallString
    if (-not $u -or -not (Missing $u)) { continue }
    $loc = [string]$p.InstallLocation
    if ($loc -and (Test-Path -LiteralPath $loc.Trim('"'))) { continue }
    Add 'uninstall' $k.Name $null $u $p.DisplayName
  }
}
# 2) App Paths
foreach ($r in 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths') {
  foreach ($k in Get-ChildItem $r -EA SilentlyContinue) { $p = P ($k.GetValue('')); if (Missing $p) { Add 'apppaths' $k.Name $null $p $k.PSChildName } }
}
# 3) Run
foreach ($r in 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run') {
  $i = Get-Item $r -EA SilentlyContinue; if (-not $i) { continue }
  foreach ($v in $i.GetValueNames()) { if (-not $v) { continue }; $p = P ($i.GetValue($v)); if (Missing $p) { Add 'run' $i.Name $v $p $v } }
}
# 4) SharedDLLs (değer adı = dosya yolu)
foreach ($r in 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SharedDLLs','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\SharedDLLs') {
  $i = Get-Item $r -EA SilentlyContinue; if (-not $i) { continue }
  foreach ($v in $i.GetValueNames()) { $p = P $v; if (Missing $p) { Add 'shareddll' $i.Name $v $p (Split-Path $v -Leaf) } }
}
# 5) MuiCache (değer adı: yol.FriendlyAppName)
$i = Get-Item 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache' -EA SilentlyContinue
if ($i) { foreach ($v in $i.GetValueNames()) { $p = P ($v -replace '\\.(FriendlyAppName|ApplicationCompany)$',''); if (Missing $p) { Add 'muicache' $i.Name $v $p ([string]$i.GetValue($v)) } } }
# 6) Compatibility Assistant
$i = Get-Item 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Compatibility Assistant\\Store' -EA SilentlyContinue
if ($i) { foreach ($v in $i.GetValueNames()) { $p = P $v; if (Missing $p) { Add 'compat' $i.Name $v $p (Split-Path $v -Leaf) } } }
# 7) Installer\\Folders (değer adı = klasör yolu)
$i = Get-Item 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Installer\\Folders' -EA SilentlyContinue
if ($i) { foreach ($v in $i.GetValueNames()) { $f = $v.TrimEnd('\\'); if ($f -match '^[a-zA-Z]:\\\\' -and $drives[$f.Substring(0,1).ToUpper()] -and -not $f.StartsWith($env:SystemRoot, 'OrdinalIgnoreCase') -and -not (Test-Path -LiteralPath $f)) { Add 'folders' $i.Name $v $f $f } } }
$out.ToArray() | ConvertTo-Json -Compress
`;

const DELETE = `
$res = @()
foreach ($i in $PEK_DATA) {
  try {
    if ($null -eq $i.value) { Remove-Item -LiteralPath ('Registry::' + $i.key) -Recurse -Force -EA Stop }
    else { Remove-ItemProperty -LiteralPath ('Registry::' + $i.key) -Name $i.value -Force -EA Stop }
    $res += $true
  } catch { $res += $false }
}
@($res) | ConvertTo-Json -Compress
`;

function register(ipcMain) {
  ipcMain.handle('reg:cats', () => CATS);
  ipcMain.handle('reg:scan', async () => parseJSON(await runPS(SCAN, {}, 180000)));
  ipcMain.handle('reg:clean', async (_e, items) => {
    // değer silinecekse anahtarın tamamı, anahtar silinecekse kendisi yedeklenir
    const backup = await backupKeys(items.map((i) => i.key), 'kayit-defteri');
    const hkcu = items.filter((i) => /^HKEY_CURRENT_USER\\/i.test(i.key));
    const hklm = items.filter((i) => !/^HKEY_CURRENT_USER\\/i.test(i.key));
    let ok = 0;
    if (hkcu.length) ok += parseJSON(await runPSData(DELETE, hkcu)).filter(Boolean).length;
    if (hklm.length) {
      try { ok += parseJSON(await runAdminPS(DELETE, hklm)).filter(Boolean).length; } catch {}
    }
    return { ok, total: items.length, backup };
  });
}

module.exports = { register };
