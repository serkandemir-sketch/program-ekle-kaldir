// Sistem bilgisi ve canlı CPU/RAM kullanımı
const os = require('os');
const { runPS, parseJSON } = require('./ps');

const SCRIPT = `
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$bb = Get-CimInstance Win32_BaseBoard
$bios = Get-CimInstance Win32_BIOS
$nt = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
$gpu = @(Get-CimInstance Win32_VideoController | ForEach-Object { [pscustomobject]@{ name=$_.Name; ram=[int64]$_.AdapterRAM; driver=$_.DriverVersion; res= if ($_.CurrentHorizontalResolution) { "$($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution) @ $($_.CurrentRefreshRate) Hz" } else { '' } } })
$mem = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { [pscustomobject]@{ size=[int64]$_.Capacity; speed=$_.ConfiguredClockSpeed; maker=$_.Manufacturer; slot=$_.DeviceLocator } })
$pd = @(Get-PhysicalDisk -EA SilentlyContinue | ForEach-Object { [pscustomobject]@{ name=$_.FriendlyName; media=[string]$_.MediaType; bus=[string]$_.BusType; health=[string]$_.HealthStatus; size=[int64]$_.Size } })
$vol = @(Get-Volume -EA SilentlyContinue | Where-Object DriveLetter | Sort-Object DriveLetter | ForEach-Object { [pscustomobject]@{ letter=[string]$_.DriveLetter; label=$_.FileSystemLabel; fs=$_.FileSystem; size=[int64]$_.Size; free=[int64]$_.SizeRemaining; health=[string]$_.HealthStatus } })
$net = @(Get-NetIPConfiguration -EA SilentlyContinue | Where-Object { $_.IPv4DefaultGateway } | ForEach-Object { [pscustomobject]@{ name=$_.InterfaceAlias; ip=($_.IPv4Address.IPAddress -join ', ') } })
$bat = Get-CimInstance Win32_Battery -EA SilentlyContinue | Select-Object -First 1
$tpm = $null; try { $t = Get-CimInstance -Namespace root/cimv2/security/microsofttpm -ClassName Win32_Tpm -EA Stop; $tpm = [string]$t.SpecVersion } catch {}
$sb = $null; try { $sb = Confirm-SecureBootUEFI -EA Stop } catch {}
[pscustomobject]@{
  computer = $env:COMPUTERNAME; user = $env:USERNAME
  osName = $os.Caption; osVersion = $nt.DisplayVersion; build = "$($os.BuildNumber).$($nt.UBR)"; arch = $os.OSArchitecture
  installDate = $os.InstallDate.ToString('dd.MM.yyyy'); lastBoot = $os.LastBootUpTime.ToString('dd.MM.yyyy HH:mm')
  maker = $cs.Manufacturer; model = $cs.Model
  board = "$($bb.Manufacturer) $($bb.Product)"; bios = "$($bios.Manufacturer) $($bios.SMBIOSBIOSVersion)"
  cpu = $cpu.Name.Trim(); cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors; cpuMhz = $cpu.MaxClockSpeed
  ram = [int64]$cs.TotalPhysicalMemory; mem = $mem; gpu = $gpu; disks = $pd; volumes = $vol; net = $net
  battery = if ($bat) { [int]$bat.EstimatedChargeRemaining } else { $null }
  tpm = $tpm; secureBoot = $sb
} | ConvertTo-Json -Compress -Depth 4
`;

let prev = null;
function cpuPercent() {
  const cpus = os.cpus();
  let idle = 0, total = 0;
  for (const c of cpus) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
  let pct = 0;
  if (prev) { const dt = total - prev.total; pct = dt ? Math.round(100 * (1 - (idle - prev.idle) / dt)) : 0; }
  prev = { idle, total };
  return pct;
}

function register(ipcMain) {
  ipcMain.handle('sys:info', async () => parseJSON(await runPS(SCRIPT, {}, 60000))[0]);
  ipcMain.handle('sys:home', () => os.homedir());
  ipcMain.handle('sys:live', () => ({
    cpu: cpuPercent(), total: os.totalmem(), free: os.freemem(), uptime: os.uptime(),
  }));
}

module.exports = { register };
