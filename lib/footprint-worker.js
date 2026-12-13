// Program boyutu işçisi: her programın diskteki tüm klasörlerini (kurulum, kullanıcı verisi, önbellek)
// ve sanal makineleri (VMware, VirtualBox, Hyper-V, WSL, Docker, Android) bulup gerçek boyutlarını ölçer.
// Bir klasör yalnızca tek bir programa yazılır; böylece toplamlar iki kez sayılmaz.
const { parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const E = process.env;
const HOME = E.USERPROFILE || '';
const LOCAL = E.LOCALAPPDATA || '';
const ROAM = E.APPDATA || '';
const PDATA = E.ProgramData || 'C:\\ProgramData';
const PF = E.ProgramFiles || 'C:\\Program Files';
const PF86 = E['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const TEMP = (() => { try { return fs.realpathSync.native(E.TEMP); } catch { return path.join(LOCAL, 'Temp'); } })();
const j = path.join;

const lower = (s) => s.toLowerCase();
const inside = (p, root) => lower(p).startsWith(lower(root).replace(/\\$/, '') + '\\');
const readdir = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return null; } };
const isDir = (d) => { try { return fs.lstatSync(d).isDirectory(); } catch { return false; } };
// diskte ayrılan alan (seyrek/sıkıştırılmış dosyalarda ve buluttaki OneDrive dosyalarında görünen boyuttan küçüktür)
const alloc = (st) => (typeof st.blocks === 'number' && (st.blocks > 0 || st.size > 4096) ? st.blocks * 512 : st.size);

let last = 0;
function progress(phase, current, force) {
  if (!force && Date.now() - last < 200) return;
  last = Date.now();
  parentPort.postMessage({ type: 'progress', phase, current });
}

// ---------- sanal makineleri bulma ----------
const WALK_SKIP = /^(windows|\$recycle\.bin|system volume information|node_modules|\.git|\$windows\.~bt|\$windows\.~ws|windows\.old|winsxs)$/i;
const IMG = /\.(vmdk|vdi|vhd|vhdx|avhd|avhdx|qcow2)$/i;
const MIN_IMG = 50 * 1024 * 1024;

function walkForVMs(drives) {
  const hit = { vmx: [], vbox: [], avd: [], img: [] };
  let n = 0;
  for (const d of drives) {
    const stack = [d];
    while (stack.length) {
      const dir = stack.pop();
      if (++n % 200 === 0) progress('Sanal makineler aranıyor', dir);
      for (const e of readdir(dir) || []) {
        if (e.isSymbolicLink()) continue;
        const p = j(dir, e.name);
        if (e.isDirectory()) {
          if (/\.avd$/i.test(e.name)) hit.avd.push(p);
          else if (!WALK_SKIP.test(e.name)) stack.push(p);
        } else if (/\.vmx$/i.test(e.name)) hit.vmx.push(p);
        else if (/\.vbox$/i.test(e.name)) hit.vbox.push(p);
        else if (IMG.test(e.name)) hit.img.push(p);
      }
    }
  }
  return hit;
}

function readText(p) {
  try {
    const b = fs.readFileSync(p);
    const t = b.toString('utf8');
    const enc = /\.encoding\s*=\s*"([^"]+)"/i.exec(t);
    if (enc && /1254|1252|8859/.test(enc[1])) { try { return new TextDecoder(enc[1].toLowerCase()).decode(b); } catch {} }
    return t;
  } catch { return ''; }
}
const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// .vmx Masaüstü/Belgeler gibi genel bir klasördeyse klasörün tamamı sanal makineye yazılmaz
const BROAD = new Set([HOME, ...['Desktop', 'Documents', 'Downloads', 'OneDrive', 'Belgeler', 'Masaüstü'].map((x) => j(HOME, x)), j(HOME, 'Documents', 'Virtual Machines'), j(HOME, 'VirtualBox VMs')].map(lower));
const isBroad = (d) => /^[a-z]:\\?$/i.test(d) || BROAD.has(lower(d));
const VMFILE = /\.(vmx|vmxf|vmdk|vmem|vmss|vmsn|vmsd|nvram|log|vbox|vbox-prev|vdi|vhd|sav)$/i;

function collectVMs(drives, wsl) {
  const hit = walkForVMs(drives);
  const vms = [];
  const seen = new Set();
  const add = (v) => { const k = lower(v.path); if (seen.has(k)) return; seen.add(k); vms.push(v); };
  const covered = (p) => vms.some((v) => (v.broad ? lower(path.dirname(p)) === lower(v.path) : inside(p, v.path) || lower(p) === lower(v.path)));

  for (const f of hit.vmx) {
    const t = readText(f);
    const g = (k) => (new RegExp('^\\s*' + k + '\\s*=\\s*"([^"]*)"', 'im').exec(t) || [])[1];
    const dir = path.dirname(f);
    add({ kind: 'vmware', name: g('displayName') || path.basename(f, path.extname(f)), os: g('guestOS') || '', path: dir, broad: isBroad(dir) });
  }
  for (const f of hit.vbox) {
    const m = /<Machine\b[^>]*>/.exec(readText(f));
    const a = (k) => ((m && new RegExp('\\b' + k + '="([^"]*)"').exec(m[0])) || [])[1];
    const dir = path.dirname(f);
    add({ kind: 'virtualbox', name: unxml(a('name') || path.basename(f, '.vbox')), os: a('OSType') || '', path: dir, broad: isBroad(dir) });
  }
  for (const d of hit.avd) add({ kind: 'android', name: path.basename(d, '.avd').replace(/_/g, ' '), os: 'Android', path: d });
  for (const w of wsl) {
    if (!w.path) continue;
    const docker = /^docker-desktop/i.test(w.name);
    const p = w.path.replace(/^\\\\\?\\/, '');
    if (isDir(p) && !isBroad(p)) add({ kind: docker ? 'docker' : 'wsl', name: w.name, os: docker ? 'Docker' : 'Linux (WSL)', path: p });
  }
  // hiçbir makineye bağlı olmayan disk görüntüleri
  for (const f of hit.img) {
    if (covered(f) || inside(f, PF) || inside(f, PF86)) continue;
    let st; try { st = fs.lstatSync(f); } catch { continue; }
    if (alloc(st) < MIN_IMG) continue;
    const ext = path.extname(f).toLowerCase();
    const kind = /\\docker\\/i.test(f) ? 'docker' : /bluestacks/i.test(f) ? 'bluestacks' : ext === '.vmdk' ? 'vmware' : ext === '.vdi' ? 'virtualbox' : /^\.a?vhdx?$/.test(ext) ? 'hyperv' : 'other';
    add({ kind, name: path.basename(f), os: 'Tek başına disk dosyası', path: f, loose: true });
  }
  return vms;
}

// sanal makine dosyasının türü: disk, anlık görüntü, bellek, günlük, iso, diğer
function vmPart(name, rel) {
  const n = lower(name);
  if (/-\d{6}(-[sf]\d+)?\.vmdk$/.test(n) || /\.(vmsn|vmsd|avhdx?)$/.test(n) || /-snapshot\d+\.vmem$/.test(n) || /(^|\\)snapshots\\/i.test(rel)) return 'snap';
  if (/\.(vmdk|vdi|vhdx?|qcow2|img)$/.test(n)) return 'disk';
  if (/\.(vmem|vmss|sav)$/.test(n)) return 'mem';
  if (/\.log(\.\d+)?$/.test(n)) return 'log';
  if (/\.iso$/.test(n)) return 'iso';
  return 'other';
}

// ---------- ölçüm ----------
const CACHE_DIR = /cache|^(temp|tmp|crashpad|crash ?dumps|logs?)$/i;

// exclude: bu klasörün içinde olup başka bir programa/makineye ait yollar
function measure(target, { exclude, onFile, splitCache, topOnly, phase }) {
  const r = { size: 0, cache: 0, files: 0, mtime: 0, denied: false };
  let st;
  try { st = fs.lstatSync(target); } catch { r.denied = true; return r; }
  const file = (p, s, name, cache) => {
    const a = alloc(s);
    r.files++;
    if (cache) r.cache += a; else r.size += a;
    if (s.mtimeMs > r.mtime) r.mtime = s.mtimeMs;
    if (onFile) onFile(p, name, a);
  };
  if (!st.isDirectory()) { file(target, st, path.basename(target), false); return r; }
  const stack = [[target, false]];
  while (stack.length) {
    const [dir, cache] = stack.pop();
    progress(phase, dir);
    const ents = readdir(dir);
    if (!ents) { r.denied = true; continue; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const p = j(dir, e.name);
      if (exclude.size && exclude.has(lower(p))) continue;
      if (e.isDirectory()) { if (!topOnly) stack.push([p, cache || (splitCache && CACHE_DIR.test(e.name))]); continue; }
      if (topOnly && !VMFILE.test(e.name)) continue;
      try { file(p, fs.lstatSync(p), e.name, cache); } catch {}
    }
  }
  return r;
}

// ---------- klasörleri programlara dağıtma ----------
const norm = (s) => lower(s || '').replace(/ı/g, 'i').replace(/[-_ ]updater$/, '').replace(/\(.*?\)/g, ' ').replace(/\b(x64|x86|64-bit|32-bit|version|sürüm|v?\d+(\.\d+)+)\b/g, ' ').replace(/[^a-z0-9ığüşöç]+/g, '');
const normPub = (s) => norm((s || '').replace(/,?\s*\b(inc|ltd|llc|gmbh|corp|corporation|co|company|limited|software|technologies|team|community|developers?)\b\.?/gi, ' '));

// adı programdan farklı olan ya da paylaşılan klasörde duran bilinen yerler: [program adı, kategori -> yollar]
const KNOWN = [
  [/vmware.*(workstation|player)/i, 'vmware', [j(ROAM, 'VMware'), j(LOCAL, 'VMware'), j(PDATA, 'VMware'), j(PF86, 'VMware'), j(PF, 'VMware'), j(PF86, 'Common Files', 'VMware')], [j(TEMP, 'vmware-' + (E.USERNAME || '')), j(TEMP, 'VMwareDnD')]],
  [/virtualbox/i, 'virtualbox', [j(HOME, '.VirtualBox')]],
  [/^google chrome$/i, '', [j(LOCAL, 'Google', 'Chrome')]],
  [/^microsoft edge$/i, '', [j(LOCAL, 'Microsoft', 'Edge')]],
  [/firefox/i, '', [j(ROAM, 'Mozilla', 'Firefox'), j(LOCAL, 'Mozilla', 'Firefox')]],
  [/^brave/i, '', [j(LOCAL, 'BraveSoftware')]],
  [/^opera/i, '', [j(ROAM, 'Opera Software'), j(LOCAL, 'Opera Software')]],
  [/docker desktop/i, 'docker', [j(LOCAL, 'Docker'), j(ROAM, 'Docker'), j(HOME, '.docker'), j(PDATA, 'DockerDesktop')]],
  [/android studio/i, 'android', [j(LOCAL, 'Android'), j(HOME, '.android'), j(HOME, '.gradle')]],
  [/bluestacks/i, 'bluestacks', [j(PDATA, 'BlueStacks_nxt'), j(PDATA, 'BlueStacks')]],
  [/visual studio code/i, '', [j(ROAM, 'Code'), j(HOME, '.vscode')]],
  [/^node\.?js/i, '', [j(ROAM, 'npm')], [j(LOCAL, 'npm-cache')]],
  [/^python 3/i, '', [], [j(LOCAL, 'pip', 'cache')]],
  [/^ollama/i, '', [j(HOME, '.ollama')]],
  [/^cursor/i, '', [j(ROAM, 'Cursor'), j(HOME, '.cursor')]],
  [/microsoft teams/i, '', [j(ROAM, 'Microsoft', 'Teams')]],
  [/(office|microsoft 365)/i, '', [j(LOCAL, 'Microsoft', 'Outlook'), j(LOCAL, 'Microsoft', 'Office'), j(PF, 'Microsoft Office'), j(PF86, 'Microsoft Office')]],
  [/onedrive/i, '', [j(LOCAL, 'Microsoft', 'OneDrive')]],
];
const VM_TITLES = { vmware: 'VMware sanal makineleri', virtualbox: 'VirtualBox sanal makineleri', hyperv: 'Hyper-V / sanal diskler', wsl: 'WSL (Linux)', docker: 'Docker', android: 'Android emülatörleri', bluestacks: 'BlueStacks', other: 'Diğer sanal diskler' };

// asla tek başına bir programa yazılmayacak klasörler
const SHARED = /^(microsoft|windows|common files|packages|temp|google|mozilla|intel|nvidia corporation|nvidia|amd|programs|package cache|windowsapps|microsoft shared|dotnet|reference assemblies|internet explorer|windows .*|windowspowershell|modifiablewindowsapps|modifiable.*|application data|history|temporary internet files|connecteddevicesplatform|d3dscache|virtualstore|publishers|start menu|ssh|regid.*|softwaredistribution|usoshared|usoprivate|identities|comms|placeholdertilelogofolder|uninstall information|installshield installation information|msbuild|crashdumps|pek.*)$/i;
const ROOTS = [PF, PF86, PDATA, LOCAL, ROAM, j(HOME, 'AppData', 'LocalLow'), j(LOCAL, 'Programs')];
const rootSet = new Set([...ROOTS, HOME, j(HOME, 'AppData'), j(PF, 'Common Files'), j(PF86, 'Common Files'), j(LOCAL, 'Microsoft'), j(ROAM, 'Microsoft'), j(PDATA, 'Microsoft'), j(PDATA, 'Package Cache'), j(LOCAL, 'Package Cache'), 'C:\\Users', TEMP, j(HOME, 'Desktop'), j(HOME, 'Documents'), j(HOME, 'Downloads')].map(lower));

function usableDir(d) {
  d = (d || '').trim().replace(/^"|"$/g, '').replace(/\//g, '\\').replace(/\\+$/, '');
  if (!/^[a-z]:\\[^\\]+/i.test(d)) return null;
  if (rootSet.has(lower(d)) || inside(d, E.SystemRoot || 'C:\\Windows') || lower(d) === lower(E.SystemRoot || 'C:\\Windows')) return null;
  if (/\\package cache(\\|$)|\\installshield installation information(\\|$)/i.test(d)) return null;
  return isDir(d) ? d : null;
}

function installDir(p) {
  const d = usableDir(p.location);
  if (d) return d;
  // kayıtta konum yoksa simge veya kaldırıcının klasöründen bul
  for (const s of [p.icon, p.uninstall]) {
    const m = /^"?([a-z]:\\[^"]*?\.(?:exe|ico|dll))/i.exec((s || '').trim());
    if (!m || /msiexec/i.test(m[1])) continue;
    let dir = path.dirname(m[1]);
    while (/^(bin|uninst.*|_?install(er)?|setup|resources|\d+(\.\d+)+)$/i.test(path.basename(dir))) dir = path.dirname(dir);
    const u = usableDir(dir);
    if (u) return u;
  }
  return null;
}

function run({ programs, store, wsl, drives }) {
  const vms = collectVMs(drives, wsl);
  const entries = programs.map((p) => ({ name: p.name, publisher: p.publisher, icon: p.icon, key: p.key, registered: (p.size || 0) * 1024, kind: 'program', paths: [], vms: [], n: norm(p.name), w: norm((p.name || '').split(/[\s\-_]/)[0]), pub: normPub(p.publisher) }));
  const owner = new Map(); // küçük harfli yol -> {entry, path, cat}
  const claim = (entry, p, cat) => {
    if (!p) return false;
    const k = lower(p);
    if (owner.has(k)) return owner.get(k).entry === entry;
    owner.set(k, { entry, path: p, cat });
    return true;
  };
  const add = (e) => { entries.push({ paths: [], vms: [], n: '', w: '', pub: '', ...e }); return entries[entries.length - 1]; };

  // 1) kurulum klasörleri
  // (aynı klasörü paylaşan programlarda klasörle aynı adı taşıyan önce gelir)
  const installs = programs.map((p, i) => ({ i, d: installDir(p) })).filter((x) => x.d);
  const named = (x) => (entries[x.i].n.includes(norm(path.basename(x.d))) ? 0 : 1);
  installs.sort((a, b) => named(a) - named(b)).forEach(({ i, d }) => {
    if (!claim(entries[i], d, 'program')) entries[i].sharedWith = owner.get(lower(d)).entry.name;
  });
  // 2) bilinen klasörler
  const vmOwner = {};
  for (const [re, vk, data, cache] of KNOWN) {
    const e = entries.find((x) => re.test(x.name));
    if (!e) continue;
    if (vk) vmOwner[vk] = e;
    for (const d of data) if (isDir(d)) claim(e, d, inside(d, PF) || inside(d, PF86) ? 'program' : 'data');
    for (const d of cache || []) if (isDir(d)) claim(e, d, 'cache');
  }
  // 3) Mağaza uygulamaları: paket + veri klasörü
  const pkgDir = j(LOCAL, 'Packages');
  const pkgs = (readdir(pkgDir) || []).filter((e) => e.isDirectory()).map((e) => e.name);
  for (const s of store) {
    const e = add({ name: s.name.replace(/^[^.]+\.(?=.)/, ''), publisher: s.publisher, kind: 'store' });
    if (s.location && isDir(s.location)) claim(e, s.location, 'program');
    const f = pkgs.find((n) => lower(n).startsWith(lower(s.name) + '_'));
    if (f) claim(e, j(pkgDir, f), 'data');
  }
  // 4) ad eşleşmesi; eşleşmeyen büyük klasörler ayrıca listelenir
  const score = (dn, e, pubScoped) => {
    if (e.kind !== 'program' || !e.n || dn.length < 3) return 0;
    if (dn === e.n) return 1000;
    if (dn === e.w && dn.length >= 4 && !/^(microsoft|windows|google|visual)$/.test(dn)) return 500;
    if (dn.length >= 5 && e.n.startsWith(dn)) return 300 + dn.length;
    if (e.n.length >= 5 && dn.startsWith(e.n)) return 200 + e.n.length;
    return pubScoped && e.w.length >= 4 && dn.startsWith(e.w) ? 50 : 0;
  };
  const best = (name, list, pubScoped) => {
    let b = null, bs = 0;
    const dn = norm(name);
    for (const e of list) { const s = score(dn, e, pubScoped); if (s > bs) { b = e; bs = s; } }
    return b;
  };
  const hasClaimInside = (d) => { for (const k of owner.keys()) if (k.startsWith(lower(d) + '\\')) return true; return false; };
  const orphans = new Map();
  for (const root of ROOTS) {
    const cat = root === PF || root === PF86 || root === j(LOCAL, 'Programs') ? 'program' : 'data';
    for (const de of readdir(root) || []) {
      if (!de.isDirectory() || de.isSymbolicLink()) continue;
      const full = j(root, de.name);
      if (owner.has(lower(full)) || rootSet.has(lower(full)) || SHARED.test(de.name)) continue;
      const dn = norm(de.name);
      const samePub = entries.filter((e) => e.kind === 'program' && e.pub.length >= 3 && e.pub === dn);
      if (samePub.length > 1) {
        // yayıncı klasörü: alt klasörleri programlara dağıt
        for (const s of readdir(full) || []) {
          if (!s.isDirectory() || s.isSymbolicLink()) continue;
          const b = best(s.name, samePub, true);
          if (b) claim(b, j(full, s.name), cat);
        }
        continue;
      }
      const b = samePub[0] || best(de.name, entries);
      if (b) { claim(b, full, cat); continue; }
      if (hasClaimInside(full) && cat === 'program') continue;
      if (!orphans.has(dn)) orphans.set(dn, add({ name: de.name, kind: 'folder' }));
      claim(orphans.get(dn), full, cat);
    }
  }
  // 5) sanal makineler: ilgili programa, program kurulu değilse kendi başlığına
  for (const v of vms) {
    let e = vmOwner[v.kind];
    if (!e) e = vmOwner[v.kind] = add({ name: VM_TITLES[v.kind], kind: 'vmgroup' });
    v.entry = e;
    e.vms.push(v);
    // makine, sahibinin zaten saydığı bir klasör olabilir: makineye aktar
    if (!v.broad) owner.set(lower(v.path), { entry: e, path: v.path, cat: 'vm', vm: v });
  }

  // ölçüm: iç içe sahiplikleri üst klasörden düş
  const all = [...owner.keys()];
  const broadFiles = new Set();
  const vmExclude = (v) => new Set(all.filter((k) => k.startsWith(lower(v.path) + '\\')));
  let i = 0;
  for (const v of vms) {
    v.parts = { disk: 0, snap: 0, mem: 0, log: 0, iso: 0, other: 0 };
    const m = measure(v.path, {
      exclude: v.broad ? new Set() : vmExclude(v), topOnly: v.broad, phase: `Sanal makine ölçülüyor (${++i}/${vms.length})`,
      onFile: (p, name, a) => { if (v.broad) broadFiles.add(lower(p)); v.parts[vmPart(name, p.slice(v.path.length + 1))] += a; },
    });
    v.size = m.size; v.files = m.files; v.mtime = m.mtime; v.denied = m.denied;
  }
  const dirs = [...owner.values()].filter((o) => !o.vm);
  i = 0;
  for (const o of dirs) {
    const k0 = lower(o.path) + '\\';
    const m = measure(o.path, {
      exclude: new Set([...all, ...broadFiles].filter((k) => k.startsWith(k0))), splitCache: o.cat === 'data', phase: `Ölçülüyor (${++i}/${dirs.length})`,
    });
    if (m.size + m.cache || m.denied) o.entry.paths.push({ path: o.path, cat: o.cat, size: m.size, cache: m.cache, files: m.files, denied: m.denied });
  }

  const out = entries.map((e) => {
    const cats = { program: 0, data: 0, cache: 0, vm: 0 };
    for (const p of e.paths) { cats[p.cat] += p.size; cats.cache += p.cache; }
    e.vms.sort((a, b) => b.size - a.size);
    for (const v of e.vms) { cats.vm += v.size; delete v.entry; }
    e.paths.sort((a, b) => b.size + b.cache - a.size - a.cache);
    const { n, w, pub, ...rest } = e;
    return { ...rest, cats, total: cats.program + cats.data + cats.cache + cats.vm, denied: e.paths.some((p) => p.denied) || e.vms.some((v) => v.denied) };
  }).filter((e) => (e.kind === 'folder' ? e.total >= 50 * 1024 * 1024 : e.kind === 'store' ? e.total > 0 : true));
  out.sort((a, b) => b.total - a.total);
  parentPort.postMessage({ type: 'done', result: { at: Date.now(), drives, entries: out } });
}

parentPort.on('message', (m) => { if (m.type === 'run') run(m); });
