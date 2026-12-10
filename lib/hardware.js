// Donanım: CPU-Z benzeri ayrıntılı bilgi + canlı izleme (CPU/çekirdek, RAM, GPU, disk, ağ, süreçler)
// Sıcaklık ve fanlar LibreHardwareMonitor (çalışırken WMI üzerinden) ve NVIDIA için nvidia-smi ile okunur.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { runPS, parseJSON, runElevated } = require('./ps');

const E = process.env;

const STATIC = `
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$cp = Get-ItemProperty 'HKLM:\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0' -EA SilentlyContinue
$cs = Get-CimInstance Win32_ComputerSystem
$bb = Get-CimInstance Win32_BaseBoard
$bios = Get-CimInstance Win32_BIOS
$arr = Get-CimInstance Win32_PhysicalMemoryArray | Select-Object -First 1
$memType = @{20='DDR';21='DDR2';24='DDR3';26='DDR4';34='DDR5';35='LPDDR5';30='LPDDR4'}
$ff = @{8='DIMM';12='SO-DIMM'}
$mods = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { [pscustomobject]@{
  slot=$_.DeviceLocator; bank=$_.BankLabel; size=[int64]$_.Capacity; speed=$_.Speed; cfgSpeed=$_.ConfiguredClockSpeed
  type=$(if ($memType[[int]$_.SMBIOSMemoryType]) { $memType[[int]$_.SMBIOSMemoryType] } else { '' }); form=$(if ($ff[[int]$_.FormFactor]) { $ff[[int]$_.FormFactor] } else { '' })
  maker=[string]$_.Manufacturer; part=([string]$_.PartNumber).Trim(); serial=([string]$_.SerialNumber).Trim(); volt=$_.ConfiguredVoltage } })
$vram = @{}
foreach ($k in Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -EA SilentlyContinue) {
  $p = Get-ItemProperty $k.PSPath -EA SilentlyContinue
  if ($p.DriverDesc -and $p.'HardwareInformation.qwMemorySize') { $vram[$p.DriverDesc] = [int64]$p.'HardwareInformation.qwMemorySize' }
}
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { [pscustomobject]@{
  name=$_.Name; maker=$_.AdapterCompatibility; proc=$_.VideoProcessor; driver=$_.DriverVersion
  driverDate=$(if ($_.DriverDate) { $_.DriverDate.ToString('dd.MM.yyyy') } else { '' })
  vram=$(if ($vram[$_.Name]) { $vram[$_.Name] } else { [int64]$_.AdapterRAM }); res="$($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution)"; hz=$_.CurrentRefreshRate; bits=$_.CurrentBitsPerPixel; pnp=$_.PNPDeviceID } })
$caches = @(Get-CimInstance Win32_CacheMemory -EA SilentlyContinue | ForEach-Object { [pscustomobject]@{ level=$_.Purpose; size=[int64]$_.InstalledSize } })
$fans = @(Get-CimInstance Win32_Fan -EA SilentlyContinue | ForEach-Object { [pscustomobject]@{ name=$_.Name; rpm=$_.DesiredSpeed; status=$_.Status } })
[pscustomobject]@{
  cpu = [pscustomobject]@{
    name=$cpu.Name.Trim(); maker=$cpu.Manufacturer; ident=[string]$cp.Identifier; socket=$cpu.SocketDesignation; arch=$cpu.Architecture
    cores=$cpu.NumberOfCores; threads=$cpu.NumberOfLogicalProcessors; enabledCores=$cpu.NumberOfEnabledCore; baseMhz=$cpu.MaxClockSpeed; curMhz=$cpu.CurrentClockSpeed; regMhz=$cp.'~MHz'
    l2=[int64]$cpu.L2CacheSize; l3=[int64]$cpu.L3CacheSize; virt=$cpu.VirtualizationFirmwareEnabled; vmMonitor=$cpu.VMMonitorModeExtensions; slat=$cpu.SecondLevelAddressTranslationExtensions
    id=$cpu.ProcessorId; voltage=$cpu.CurrentVoltage; dataWidth=$cpu.DataWidth; caption=$cpu.Caption; hyperv=$cs.HypervisorPresent }
  board = [pscustomobject]@{ maker=$bb.Manufacturer; product=$bb.Product; version=$bb.Version; serial=$bb.SerialNumber; sysMaker=$cs.Manufacturer; sysModel=$cs.Model; type=$cs.PCSystemType }
  bios = [pscustomobject]@{ maker=$bios.Manufacturer; version=$bios.SMBIOSBIOSVersion; date=$(if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('dd.MM.yyyy') } else { '' }); smbios="$($bios.SMBIOSMajorVersion).$($bios.SMBIOSMinorVersion)"; firmware=$env:firmware_type }
  mem = [pscustomobject]@{ total=[int64]$cs.TotalPhysicalMemory; slots=$arr.MemoryDevices; maxCap=[int64]$arr.MaxCapacityEx; modules=$mods }
  gpus = $gpus; caches = $caches; fans = $fans
} | ConvertTo-Json -Compress -Depth 5
`;

// canlı döngü: saniyede bir JSON satırı yazar (sayaçlar WMI'dan; Türkçe Windows'ta da çalışır)
const LOOP = `
$ErrorActionPreference = 'SilentlyContinue'
$n = 0; $ncpu = [Environment]::ProcessorCount
$ns = $null
foreach ($cand in 'root/LibreHardwareMonitor','root/OpenHardwareMonitor') { try { Get-CimInstance -Namespace $cand -ClassName Hardware -EA Stop | Out-Null; $ns = $cand; break } catch {} }
while ($true) {
  $o = @{}
  $pi = Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'"
  if ($pi) { $o.perf = [int]$pi.PercentProcessorPerformance; $o.freq = [int]$pi.ProcessorFrequency }
  $eng = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine)
  if ($eng.Count) {
    $by = @{}; foreach ($e in $eng) { if ($e.Name -match 'engtype_([A-Za-z0-9]+)') { $t = $matches[1]; $by[$t] = [int]$by[$t] + [int]$e.UtilizationPercentage } }
    $o.gpu = [Math]::Min(100, ($by.Values | Measure-Object -Maximum).Maximum); $o.gpu3d = [Math]::Min(100, [int]$by['3D'])
  }
  $gm = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory)
  if ($gm.Count) { $o.vram = [int64](($gm | Measure-Object DedicatedUsage -Sum).Sum); $o.vshared = [int64](($gm | Measure-Object SharedUsage -Sum).Sum) }
  $d = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
  if ($d) { $o.dr = [int64]$d.DiskReadBytesPersec; $o.dw = [int64]$d.DiskWriteBytesPersec; $o.dbusy = [Math]::Max(0, 100 - [int]$d.PercentIdleTime) }
  $ni = @(Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface)
  $o.nr = [int64](($ni | Measure-Object BytesReceivedPersec -Sum).Sum); $o.ns = [int64](($ni | Measure-Object BytesSentPersec -Sum).Sum)
  if ($n % 3 -eq 0) {
    $pp = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -notin '_Total','Idle' }
    $o.procs = @($pp | Sort-Object PercentProcessorTime -Descending | Select-Object -First 8 | ForEach-Object { @{ n=$_.Name; c=[Math]::Round($_.PercentProcessorTime / $ncpu, 1); m=[int64]$_.WorkingSetPrivate } })
    $o.mprocs = @($pp | Sort-Object WorkingSetPrivate -Descending | Select-Object -First 8 | ForEach-Object { @{ n=$_.Name; c=[Math]::Round($_.PercentProcessorTime / $ncpu, 1); m=[int64]$_.WorkingSetPrivate } })
  }
  if ($ns) {
    $hw = @{}; foreach ($h in Get-CimInstance -Namespace $ns -ClassName Hardware) { $hw[$h.Identifier] = $h.Name }
    $o.sensors = @(Get-CimInstance -Namespace $ns -ClassName Sensor | Where-Object { $_.SensorType -in 'Temperature','Fan','Control','Power','Clock','Load','Voltage' } | ForEach-Object {
      @{ hw=[string]$hw[$_.Parent]; n=$_.Name; t=$_.SensorType; v=[Math]::Round([double]$_.Value, 1); mn=[Math]::Round([double]$_.Min, 1); mx=[Math]::Round([double]$_.Max, 1) } })
    $o.src = $ns
  } elseif ($n % 5 -eq 0) {
    $tz = @(Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -EA SilentlyContinue)
    if ($tz.Count) { $o.sensors = @($tz | ForEach-Object { @{ hw='ACPI'; n=$_.InstanceName; t='Temperature'; v=[Math]::Round($_.CurrentTemperature / 10 - 273.15, 1); mn=0; mx=0 } }); $o.src = 'acpi' }
  }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush()
  $n++
  Start-Sleep -Milliseconds 900
}
`;

const TOOLS = {
  lhm: { id: 'LibreHardwareMonitor.LibreHardwareMonitor', name: 'LibreHardwareMonitor', exe: ['LibreHardwareMonitor.exe'], admin: true },
  fancontrol: { id: 'Rem0o.FanControl', name: 'FanControl', exe: ['FanControl.exe'], admin: true },
  openrgb: { id: 'OpenRGB.OpenRGB', name: 'OpenRGB', exe: ['OpenRGB.exe'], args: '--server --startminimized', admin: false },
};

function findExe(tool) {
  const roots = [E.ProgramFiles, E['ProgramFiles(x86)'], path.join(E.LOCALAPPDATA, 'Programs'), path.join(E.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages')].filter(Boolean);
  // winget taşınabilir paketleri Packages altında alt klasöre açar: iki seviye ara
  for (const r of roots) {
    let l1; try { l1 = fs.readdirSync(r); } catch { continue; }
    for (const a of l1) {
      const d1 = path.join(r, a);
      for (const exe of tool.exe) {
        const p1 = path.join(d1, exe);
        if (fs.existsSync(p1)) return p1;
        let l2; try { l2 = fs.readdirSync(d1); } catch { continue; }
        for (const b of l2) { const p2 = path.join(d1, b, exe); if (fs.existsSync(p2)) return p2; }
      }
    }
  }
  return null;
}

function isRunning(exe) {
  return new Promise((res) => execFile('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/NH'], { windowsHide: true }, (e, out) => res((out || '').toLowerCase().includes(exe.toLowerCase()))));
}

function findNvidiaSmi() {
  const c = [path.join(E.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe'), path.join(E.ProgramFiles || '', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')];
  return c.find((p) => fs.existsSync(p)) || null;
}

let loop = null, nv = null, timer = null, last = {}, nvData = null, prevCpu = null, sender = null;

function coreUsage() {
  const cpus = os.cpus();
  const now = cpus.map((c) => { const t = c.times; return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq }; });
  let res = now.map(() => 0);
  if (prevCpu && prevCpu.length === now.length) res = now.map((c, i) => { const dt = c.total - prevCpu[i].total; return dt ? Math.round(100 * (1 - (c.idle - prevCpu[i].idle) / dt)) : 0; });
  prevCpu = now;
  return { cores: res, mhz: cpus.map((c) => c.speed) };
}

function start(s) {
  sender = s;
  if (timer) return;
  loop = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + LOOP], { windowsHide: true });
  let buf = '';
  loop.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith('{')) { try { const o = JSON.parse(line); last = { ...last, ...o }; if (!o.sensors && last.src !== 'acpi') delete last.sensors; } catch {} }
    }
  });
  const smi = findNvidiaSmi();
  if (smi) {
    nv = spawn(smi, ['--query-gpu=name,temperature.gpu,fan.speed,utilization.gpu,memory.used,memory.total,power.draw,power.limit,clocks.gr,clocks.mem', '--format=csv,noheader,nounits', '-l', '1'], { windowsHide: true });
    nv.stdout.on('data', (d) => {
      const rows = d.toString().trim().split(/\r?\n/).map((l) => l.split(',').map((x) => x.trim()));
      nvData = rows.map((r) => ({ name: r[0], temp: +r[1], fan: +r[2], util: +r[3], memUsed: +r[4] * 1048576, memTotal: +r[5] * 1048576, power: +r[6], powerLimit: +r[7], clock: +r[8], memClock: +r[9] }));
    });
  }
  coreUsage();
  timer = setInterval(() => {
    if (!sender || sender.isDestroyed()) return stop();
    const c = coreUsage();
    const cpu = c.cores.length ? Math.round(c.cores.reduce((a, b) => a + b, 0) / c.cores.length) : 0;
    sender.send('hw:tick', { t: Date.now(), cpu, ...c, ramTotal: os.totalmem(), ramFree: os.freemem(), uptime: os.uptime(), ...last, nvidia: nvData });
  }, 1000);
}

function stop() {
  clearInterval(timer); timer = null;
  try { loop && loop.kill(); } catch {}
  try { nv && nv.kill(); } catch {}
  loop = nv = null;
}

function register(ipcMain) {
  ipcMain.handle('hw:static', async () => parseJSON(await runPS(STATIC, {}, 90000))[0]);
  ipcMain.handle('hw:start', (e) => { start(e.sender); return true; });
  ipcMain.handle('hw:stop', () => { stop(); return true; });
  ipcMain.handle('hw:tools', async () => {
    const out = {};
    for (const [k, t] of Object.entries(TOOLS)) {
      const exe = findExe(t);
      out[k] = { name: t.name, installed: !!exe, running: await isRunning(t.exe[0]), exe };
    }
    out.nvidia = !!findNvidiaSmi();
    return out;
  });
  ipcMain.handle('hw:install', (e, key) => new Promise((resolve) => {
    const t = TOOLS[key];
    if (!t) return resolve({ ok: false });
    const p = spawn('winget', ['install', '--id', t.id, '-e', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'], { windowsHide: true });
    const h = (d) => { const l = d.toString('utf8').split('\r').pop().trim(); if (l) e.sender.send('hw:install-progress', { key, text: l }); };
    p.stdout.on('data', h); p.stderr.on('data', h);
    p.on('close', (code) => resolve({ ok: code === 0, code }));
    p.on('error', (err) => resolve({ ok: false, error: err.message }));
  }));
  ipcMain.handle('hw:launch', async (_e, key) => {
    const t = TOOLS[key];
    const exe = t && findExe(t);
    if (!exe) return { error: 'Program bulunamadı. Önce kurun.' };
    if (await isRunning(t.exe[0])) return { ok: true, already: true };
    try {
      if (t.admin) {
        // UAC sorusundan sonra çalışmaya devam eder; bitmesini beklemeyiz
        runPS(`Start-Process -FilePath $env:PEK_FILE ${t.args ? '-ArgumentList $env:PEK_ARGS ' : ''}-Verb RunAs`, { PEK_FILE: exe, PEK_ARGS: t.args || '' }, 60000).catch(() => {});
      } else {
        spawn(exe, t.args ? t.args.split(' ') : [], { detached: true, stdio: 'ignore' }).unref();
      }
      return { ok: true };
    } catch (err) { return { error: err.message }; }
  });
}

module.exports = { register, stop };
