const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PREFIX = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference="SilentlyContinue";';

// PowerShell komutu çalıştırır, stdout'u UTF-8 metin olarak döner
function runPS(script, env = {}, timeout = 120000) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PREFIX + script],
      { env: { ...process.env, ...env }, maxBuffer: 128 * 1024 * 1024, windowsHide: true, timeout, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).trim()));
        resolve(stdout);
      }
    );
  });
}

function parseJSON(text) {
  const t = (text || '').trim();
  if (!t) return [];
  const v = JSON.parse(t);
  return Array.isArray(v) ? v : [v];
}

let adminCache = null;
function isAdmin() {
  if (adminCache !== null) return Promise.resolve(adminCache);
  return new Promise((resolve) => {
    execFile('net', ['session'], { windowsHide: true }, (err) => resolve((adminCache = !err)));
  });
}

// Bir programı yönetici izniyle (UAC) çalıştırıp bitmesini bekler.
function runElevated(file, args) {
  const script =
    '$p = Start-Process -FilePath $env:PEK_FILE -ArgumentList $env:PEK_ARGS -Verb RunAs -WindowStyle Hidden -PassThru -Wait; ' +
    'Write-Output $p.ExitCode';
  return runPS(script, { PEK_FILE: file, PEK_ARGS: args }, 0).then((o) => parseInt(o.trim(), 10));
}

// Bir PowerShell betiğini yönetici olarak çalıştırır (gerekirse tek UAC sorusu).
// Betik çıktısı geri döner. Veriler $env yerine $PEK_DATA (JSON) ile verilir.
async function runAdminPS(script, data = null) {
  const dataLine = data === null ? '' : `$PEK_DATA = Get-Content -Raw -Encoding UTF8 -LiteralPath '${writeTemp('json', JSON.stringify(data))}' | ConvertFrom-Json;`;
  if (await isAdmin()) return runPS(dataLine + script, {}, 0);
  const out = path.join(os.tmpdir(), `pek-${Date.now()}-${Math.random().toString(36).slice(2)}.out`);
  const body = PREFIX + dataLine + `& { ${script} } *>&1 | Out-File -Encoding utf8 -LiteralPath '${out}'`;
  const file = writeTemp('ps1', '﻿' + body);
  await runElevated('powershell.exe', `-NoProfile -ExecutionPolicy Bypass -File "${file}"`);
  try { return fs.readFileSync(out, 'utf8').replace(/^﻿/, ''); }
  catch { return ''; }
  finally { try { fs.unlinkSync(out); fs.unlinkSync(file); } catch {} }
}

// Normal yetkiyle, $PEK_DATA verisiyle betik çalıştırır
async function runPSData(script, data, timeout = 180000) {
  const f = writeTemp('json', JSON.stringify(data));
  try { return await runPS(`$PEK_DATA = Get-Content -Raw -Encoding UTF8 -LiteralPath '${f}' | ConvertFrom-Json;` + script, {}, timeout); }
  finally { try { fs.unlinkSync(f); } catch {} }
}

function writeTemp(ext, content) {
  const f = path.join(os.tmpdir(), `pek-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
  fs.writeFileSync(f, content, 'utf8');
  return f;
}

// PowerShell tek tırnaklı string için kaçış
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

module.exports = { runPS, runPSData, parseJSON, runElevated, runAdminPS, isAdmin, q };
