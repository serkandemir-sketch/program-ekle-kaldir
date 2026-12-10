const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const wildRe = (seg) => new RegExp('^' + seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');

// "C:\a\*\Cache\*" gibi kalıpları gerçek yollara çevirir
async function expand(pattern) {
  const parts = pattern.split('\\');
  let cur = [parts[0] + '\\'];
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg) continue;
    const next = [];
    for (const base of cur) {
      if (!/[*?]/.test(seg)) {
        const p = path.join(base, seg);
        try { await fsp.lstat(p); next.push(p); } catch {}
        continue;
      }
      let ents;
      try { ents = await fsp.readdir(base, { withFileTypes: true }); } catch { continue; }
      const re = wildRe(seg);
      for (const e of ents) if (re.test(e.name)) next.push(path.join(base, e.name));
    }
    cur = next;
    if (!cur.length) break;
  }
  return cur;
}

// Bir dosya/klasörün boyutunu hesaplar; en büyük dosyaları toplar.
// minAgeMs: bundan yeni dosyalar sayılmaz.
async function measure(target, { minAgeMs = 0, top = null, topN = 40, now = Date.now() } = {}) {
  let size = 0, count = 0, denied = false;
  const consider = (p, st) => {
    if (minAgeMs && now - st.mtimeMs < minAgeMs) return;
    size += st.size; count++;
    if (top) {
      top.push({ path: p, size: st.size });
      if (top.length > topN * 3) { top.sort((a, b) => b.size - a.size); top.length = topN; }
    }
  };
  let st;
  try { st = await fsp.lstat(target); } catch { return { size, count, denied: true }; }
  if (st.isSymbolicLink()) return { size, count, denied };
  if (!st.isDirectory()) { consider(target, st); return { size, count, denied }; }
  const stack = [target];
  while (stack.length) {
    const dir = stack.pop();
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { denied = true; continue; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { stack.push(p); continue; }
      try { consider(p, await fsp.lstat(p)); } catch {}
    }
  }
  return { size, count, denied };
}

// Hedefi siler. Klasörse içindeki (yeterince eski) dosyaları siler, boş kalan alt klasörleri kaldırır.
// removeRoot: hedef klasörün kendisi de (boşsa) silinsin mi.
async function remove(target, { minAgeMs = 0, removeRoot = true, now = Date.now() } = {}) {
  let freed = 0, failed = 0, removed = 0;
  let st;
  try { st = await fsp.lstat(target); } catch { return { freed, failed, removed }; }
  if (!st.isDirectory() || st.isSymbolicLink()) {
    if (minAgeMs && now - st.mtimeMs < minAgeMs) return { freed, failed, removed };
    try { await fsp.rm(target, { force: true }); freed += st.isSymbolicLink() ? 0 : st.size; removed++; } catch { failed++; }
    return { freed, failed, removed };
  }
  const dirs = [];
  const stack = [target];
  while (stack.length) {
    const dir = stack.pop();
    dirs.push(dir);
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { failed++; continue; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) { try { await fsp.rm(p, { force: true }); } catch {} continue; }
      if (e.isDirectory()) { stack.push(p); continue; }
      let s;
      try { s = await fsp.lstat(p); } catch { continue; }
      if (minAgeMs && now - s.mtimeMs < minAgeMs) continue;
      try { await fsp.rm(p, { force: true }); freed += s.size; removed++; }
      catch { failed++; }
    }
  }
  for (let i = dirs.length - 1; i >= 0; i--) {
    if (dirs[i] === target && !removeRoot) continue;
    try { await fsp.rmdir(dirs[i]); } catch {}
  }
  return { freed, failed, removed };
}

module.exports = { expand, measure, remove };
