// Disk analiz işçisi: klasör ağacı boyutları, en büyük dosyalar, çift dosyalar
const { parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let dirs = null;      // Map<path, {size, files, children: Set<string>}>
let candidates = [];  // çift dosya adayları {path, size, mtime}
let bigFiles = [];
let cancelled = false;

const SYS = /^[a-z]:\\(windows|program files|program files \(x86\)|programdata|\$recycle\.bin|system volume information|recovery|\$windows\.~bt|\$windows\.~ws|windows\.old)(\\|$)/i;
// program/uygulama verisi olabilecek yerler kopya aramasına girmez (.local, .cache gibi gizli klasörler dahil)
const DUP_SKIP = /\\appdata\\|\\node_modules\\|\\\.[^\\]+\\|\\site-packages\\|\\steamapps\\|\\onedrive\\/i;
const ROOT_SYS = /^[a-z]:\\(pagefile|hiberfil|swapfile|dumpstack\.log)\.?/i;

function scan(root) {
  cancelled = false;
  dirs = new Map();
  candidates = [];
  bigFiles = [];
  const order = [];
  const stack = [root];
  dirs.set(root, { size: 0, files: 0, children: new Set() });
  let nFiles = 0, nBytes = 0, last = Date.now();
  while (stack.length) {
    if (cancelled) return parentPort.postMessage({ type: 'cancelled' });
    const dir = stack.pop();
    order.push(dir);
    const node = dirs.get(dir);
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { node.denied = true; continue; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        dirs.set(p, { size: 0, files: 0, children: new Set() });
        node.children.add(p);
        stack.push(p);
        continue;
      }
      let st;
      try { st = fs.lstatSync(p); } catch { continue; }
      node.size += st.size; node.files++;
      nFiles++; nBytes += st.size;
      const sys = SYS.test(p) || ROOT_SYS.test(p);
      if (st.size >= 50 * 1024 * 1024) bigFiles.push({ path: p, size: st.size, mtime: st.mtimeMs, sys });
      if (st.size >= 1024 * 1024 && !sys && !DUP_SKIP.test(p)) candidates.push({ path: p, size: st.size, mtime: st.mtimeMs });
    }
    if (Date.now() - last > 250) {
      last = Date.now();
      parentPort.postMessage({ type: 'progress', files: nFiles, bytes: nBytes, current: dir });
    }
  }
  // boyutları yukarı taşı
  for (let i = order.length - 1; i >= 0; i--) {
    const n = dirs.get(order[i]);
    n.total = n.size;
    n.count = n.files;
    for (const c of n.children) { const cn = dirs.get(c); n.total += cn.total; n.count += cn.count; }
  }
  bigFiles.sort((a, b) => b.size - a.size);
  bigFiles = bigFiles.slice(0, 500);
  parentPort.postMessage({ type: 'done', files: nFiles, bytes: nBytes });
}

function children(p) {
  const n = dirs && dirs.get(p);
  if (!n) return null;
  const list = [...n.children].map((c) => {
    const cn = dirs.get(c);
    return { path: c, name: path.basename(c), size: cn.total, count: cn.count, dir: true, denied: !!cn.denied, sys: SYS.test(c + '\\') };
  });
  if (n.size) list.push({ path: p, name: `(bu klasördeki ${n.files} dosya)`, size: n.size, count: n.files, dir: false, filesHere: true });
  list.sort((a, b) => b.size - a.size);
  return { path: p, size: n.total, count: n.count, items: list.slice(0, 300) };
}

function hashFile(p, limit) {
  const h = crypto.createHash('sha1');
  const fd = fs.openSync(p, 'r');
  try {
    const st = fs.fstatSync(fd);
    const buf = Buffer.allocUnsafe(1024 * 1024);
    if (limit && st.size > limit * 2) {
      // hızlı imza: baş ve son
      let n = fs.readSync(fd, buf, 0, limit, 0); h.update(buf.subarray(0, n));
      n = fs.readSync(fd, buf, 0, limit, st.size - limit); h.update(buf.subarray(0, n));
    } else {
      let pos = 0, n;
      while ((n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0) { h.update(buf.subarray(0, n)); pos += n; if (cancelled) break; }
    }
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

function findDups() {
  cancelled = false;
  const bySize = new Map();
  for (const c of candidates) { if (!bySize.has(c.size)) bySize.set(c.size, []); bySize.get(c.size).push(c); }
  const groups = [...bySize.values()].filter((g) => g.length > 1);
  const total = groups.reduce((s, g) => s + g.length, 0);
  let done = 0, last = 0;
  const result = [];
  for (const g of groups) {
    const quick = new Map();
    for (const f of g) {
      if (cancelled) return parentPort.postMessage({ type: 'cancelled' });
      done++;
      if (Date.now() - last > 250) { last = Date.now(); parentPort.postMessage({ type: 'dprogress', done, total, current: f.path }); }
      let k; try { k = hashFile(f.path, 64 * 1024); } catch { continue; }
      if (!quick.has(k)) quick.set(k, []); quick.get(k).push(f);
    }
    for (const qg of quick.values()) {
      if (qg.length < 2) continue;
      const full = new Map();
      for (const f of qg) {
        let k; try { k = qg[0].size > 128 * 1024 ? hashFile(f.path, 0) : 'same'; } catch { continue; }
        if (!full.has(k)) full.set(k, []); full.get(k).push(f);
      }
      for (const fg of full.values()) if (fg.length > 1) result.push({ size: fg[0].size, files: fg.sort((a, b) => a.mtime - b.mtime) });
    }
  }
  result.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1));
  parentPort.postMessage({ type: 'dups', groups: result.slice(0, 1000) });
}

parentPort.on('message', (m) => {
  if (m.type === 'scan') scan(m.root);
  else if (m.type === 'cancel') cancelled = true;
  else if (m.type === 'children') parentPort.postMessage({ type: 'children', reqId: m.reqId, data: children(m.path) });
  else if (m.type === 'big') parentPort.postMessage({ type: 'big', reqId: m.reqId, data: bigFiles });
  else if (m.type === 'dups') findDups();
  else if (m.type === 'forget') {
    // silinen dosyaları listelerden çıkar
    const s = new Set(m.paths);
    bigFiles = bigFiles.filter((f) => !s.has(f.path));
    candidates = candidates.filter((f) => !s.has(f.path));
  }
});
