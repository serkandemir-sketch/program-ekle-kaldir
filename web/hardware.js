// Donanım izleme (CPU-Z benzeri) ve RGB aydınlatma
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const fmtRate = (b) => (b == null ? '—' : fmtBytes(b) + '/sn');
const MHz = (m) => (m ? (m >= 1000 ? (m / 1000).toFixed(2).replace('.', ',') + ' GHz' : m + ' MHz') : '—');

// ---------- çizgi grafik ----------
class Spark {
  constructor(canvas, max = 100) { this.c = canvas; this.max = max; this.data = []; this.data2 = null; }
  push(v, v2) {
    this.data.push(v || 0); if (this.data.length > 60) this.data.shift();
    if (v2 !== undefined) { this.data2 = this.data2 || []; this.data2.push(v2 || 0); if (this.data2.length > 60) this.data2.shift(); }
    this.draw();
  }
  draw() {
    const c = this.c, dpr = devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w) return;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const max = this.max === 'auto' ? Math.max(1, ...this.data, ...(this.data2 || [])) * 1.15 : this.max;
    const line = (d, col, fill) => {
      if (d.length < 2) return;
      g.beginPath();
      d.forEach((v, i) => { const x = w - (d.length - 1 - i) * (w / 59), y = h - (Math.min(v, max) / max) * (h - 4) - 2; i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.strokeStyle = col; g.lineWidth = 2; g.stroke();
      if (fill) {
        g.lineTo(w, h); g.lineTo(w - (d.length - 1) * (w / 59), h); g.closePath();
        const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, col + '55'); gr.addColorStop(1, col + '00');
        g.fillStyle = gr; g.fill();
      }
    };
    const a1 = cssVar('--accent'), a2 = cssVar('--accent2');
    line(this.data, a1.length === 7 ? a1 : '#4f7cff', true);
    if (this.data2) line(this.data2, a2.length === 7 && a2 !== a1 ? a2 : '#f59e0b', false);
  }
}

// ---------- canlı ----------
const M = {}; // meter id -> {el, spark}
const METERS = [
  ['cpu', '🧠 İşlemci', 100], ['ram', '🧮 Bellek', 100], ['gpu', '🎮 Ekran kartı', 100],
  ['disk', '💾 Disk', 'auto'], ['net', '🌐 Ağ', 'auto'], ['temp', '🌡 Sıcaklık', 110],
];
function buildMeters() {
  $('#meters').innerHTML = METERS.map(([id, t]) => `<div class="meter" id="m-${id}"><div class="top"><span class="muted">${t}</span><span class="muted" data-sub></span></div><div class="val" data-val>—</div><canvas></canvas><div class="muted" data-foot></div></div>`).join('');
  for (const [id, , max] of METERS) { const el = $('#m-' + id); M[id] = { el, spark: new Spark(el.querySelector('canvas'), max) }; }
}
function setMeter(id, val, sub, foot, v1, v2) {
  const m = M[id]; if (!m) return;
  m.el.querySelector('[data-val]').innerHTML = val;
  m.el.querySelector('[data-sub]').textContent = sub || '';
  m.el.querySelector('[data-foot]').innerHTML = foot || '';
  m.spark.push(v1, v2);
}

function tempClass(t) { return t >= 85 ? 'temp-hot' : t >= 70 ? 'temp-warm' : ''; }

let lastTick = null;
function groupProcs(list) {
  const map = new Map();
  for (const p of list || []) {
    const n = p.n.replace(/#\d+$/, '');
    const x = map.get(n) || { n, c: 0, m: 0, k: 0 };
    x.c += p.c; x.m += p.m; x.k++; map.set(n, x);
  }
  return [...map.values()];
}

API.on('hw:tick', (d) => {
  lastTick = d;
  const used = d.ramTotal - d.ramFree;
  const curMhz = d.freq && d.perf ? Math.round((d.freq * d.perf) / 100) : null;
  setMeter('cpu', `%${d.cpu}`, curMhz ? MHz(curMhz) : '', `${d.cores.length} mantıksal çekirdek`, d.cpu);
  setMeter('ram', fmtBytes(used), `%${Math.round((100 * used) / d.ramTotal)}`, `Toplam ${fmtBytes(d.ramTotal)} · Boş ${fmtBytes(d.ramFree)}`, (100 * used) / d.ramTotal);
  const nv = d.nvidia && d.nvidia[0];
  const gpu = nv ? nv.util : d.gpu;
  setMeter('gpu', gpu != null ? `%${gpu}` : '—', nv ? `${nv.clock} MHz` : '',
    nv ? `VRAM ${fmtBytes(nv.memUsed)} / ${fmtBytes(nv.memTotal)} · ${nv.power ? nv.power.toFixed(0) + ' W' : ''}` : d.vram != null ? `Ayrılmış VRAM ${fmtBytes(d.vram)} · Paylaşılan ${fmtBytes(d.vshared)}` : '', gpu);
  setMeter('disk', `%${d.dbusy ?? 0}`, 'meşgul', `⬇ Okuma ${fmtRate(d.dr)} · ⬆ Yazma ${fmtRate(d.dw)}`, (d.dr || 0) / 1048576, (d.dw || 0) / 1048576);
  setMeter('net', fmtRate(d.nr), '⬇ indirme', `⬆ Yükleme ${fmtRate(d.ns)}`, (d.nr || 0) / 1024, (d.ns || 0) / 1024);
  // sıcaklık: işlemci paketi / en sıcak işlemci sensörü + ekran kartı
  const temps = (d.sensors || []).filter((s) => s.t === 'Temperature' && s.v > 0);
  const cpuT = temps.filter((s) => /cpu|core|package|tctl|tdie|ccd/i.test(s.n + ' ' + s.hw) && !/gpu/i.test(s.hw)).sort((a, b) => (/package|tctl/i.test(b.n) - /package|tctl/i.test(a.n)) || b.v - a.v)[0];
  const gpuT = nv ? nv.temp : (temps.find((s) => /gpu|nvidia|radeon|geforce/i.test(s.hw + ' ' + s.n)) || {}).v;
  if (cpuT || gpuT != null || temps.length) {
    const main = cpuT ? cpuT.v : gpuT ?? temps[0].v;
    setMeter('temp', `<span class="${tempClass(main)}">${main.toFixed(0)} °C</span>`, cpuT ? 'işlemci' : 'ekran kartı',
      [cpuT ? `İşlemci ${cpuT.v.toFixed(0)} °C` : '', gpuT != null ? `Ekran kartı ${(+gpuT).toFixed(0)} °C` : ''].filter(Boolean).join(' · '), cpuT ? cpuT.v : main, gpuT != null && cpuT ? +gpuT : undefined);
  } else {
    setMeter('temp', '—', '', '<button class="linkbtn" data-goto-sensors>Sıcaklıkları görmek için sensör aracını kurun →</button>', 0);
  }
  // çekirdekler
  const cores = $('#cores');
  if (cores.children.length !== d.cores.length) cores.innerHTML = d.cores.map((_, i) => `<div class="core" title="Çekirdek ${i}"><div></div><span>${i}</span></div>`).join('');
  d.cores.forEach((v, i) => { const c = cores.children[i]; c.firstChild.style.height = v + '%'; c.title = `Çekirdek ${i}: %${v}`; });
  // süreçler
  if (d.procs) {
    const row = (p) => `<div class="sensor-row" style="grid-template-columns:minmax(0,1fr) 70px 90px"><span>${esc(p.n)}${p.k > 1 ? ` <span class="muted">×${p.k}</span>` : ''}</span><span>%${p.c.toFixed(1)}</span><span>${fmtBytes(p.m)}</span></div>`;
    const hdr = '<div class="sensor-row h" style="grid-template-columns:minmax(0,1fr) 70px 90px"><span>Süreç</span><span>İşlemci</span><span>Bellek</span></div>';
    $('#topCpu').innerHTML = hdr + groupProcs(d.procs).sort((a, b) => b.c - a.c).slice(0, 7).map(row).join('');
    $('#topMem').innerHTML = hdr + groupProcs(d.mprocs).sort((a, b) => b.m - a.m).slice(0, 7).map(row).join('');
  }
  if (!$('#hw-sensors').hidden) renderSensors();
});
$('#meters').addEventListener('click', (e) => { if (e.target.closest('[data-goto-sensors]')) $('[data-hw="sensors"]').click(); });

// ---------- ayrıntı sekmeleri ----------
let hwStatic = null;
const kv = (rows) => `<div class="kv">${rows.filter((r) => r[1] !== '' && r[1] != null && r[1] !== 'None').map(([k, v]) => `<div>${esc(k)}</div><div>${v}</div>`).join('')}</div>`;
const card = (t, b) => `<div class="card"><h3>${t}</h3>${b}</div>`;

function renderStatic(s) {
  const c = s.cpu;
  const m = /Family (\d+) Model (\d+) Stepping (\d+)/.exec(c.ident || c.caption || '') || [];
  const caches = [...new Map((s.caches || []).filter((x) => x.size && !/^L[23]/i.test(x.level || '')).map((x) => [x.level + x.size, x])).values()];
  $('#hw-cpu').innerHTML = `<div class="hw-grid">
    ${card('İşlemci', kv([['Ad', esc(c.name)], ['Üretici', esc(c.maker)], ['Soket', esc(c.socket)], ['Aile / Model / Adım', m[1] ? `${m[1]} / ${m[2]} / ${m[3]}` : esc(c.ident)],
      ['Çekirdek', `${c.cores} fiziksel · ${c.threads} mantıksal`], ['Temel hız', MHz(c.baseMhz)], ['Veri genişliği', c.dataWidth ? c.dataWidth + ' bit' : ''], ['Kimlik', esc(c.id)]]))}
    ${card('Önbellek', kv([['L2', c.l2 ? fmtBytes(c.l2 * 1024) : '—'], ['L3', c.l3 ? fmtBytes(c.l3 * 1024) : '—'], ...caches.map((x) => [esc((x.level || 'Önbellek').replace(/cache/i, '').trim() + ' (çekirdek başı)'), fmtBytes(x.size * 1024)])]))}
    ${card('Sanallaştırma', kv([['Donanım sanallaştırma', c.virt ? '<span class="status-ok">Açık</span>' : c.hyperv ? 'Hiper yönetici altında çalışıyor' : '<span class="status-bad">Kapalı</span>'],
      ['VM uzantıları', c.vmMonitor ? 'Var' : '—'], ['SLAT', c.slat ? 'Var' : '—'], ['Hiper yönetici', c.hyperv ? 'Var (Hyper-V / VM)' : 'Yok']]))}
    ${card('Anlık saat hızları', '<div id="cpuClocks" class="muted">Canlı veriler bekleniyor…</div>')}
  </div>`;
  const mem = s.mem;
  $('#hw-mem').innerHTML = `<div class="hw-grid">
    ${card('Genel', kv([['Toplam', fmtBytes(mem.total)], ['Takılı modül', (mem.modules || []).length], ['Yuva sayısı', mem.slots], ['Azami kapasite', mem.maxCap ? fmtBytes(mem.maxCap * 1024) : '']]))}
    ${(mem.modules || []).map((x) => card(`📟 ${esc(x.slot || x.bank)}`, kv([['Boyut', fmtBytes(x.size)], ['Tür', esc([x.type, x.form].filter(Boolean).join(' '))], ['Hız', x.cfgSpeed ? `${x.cfgSpeed} MT/s` + (x.speed && x.speed !== x.cfgSpeed ? ` (azami ${x.speed})` : '') : ''],
      ['Üretici', esc(x.maker)], ['Parça no', esc(x.part)], ['Seri no', esc(x.serial)], ['Voltaj', x.volt ? (x.volt / 1000).toFixed(2) + ' V' : '']]))).join('')}
  </div>`;
  $('#hw-gpu').innerHTML = `<div class="hw-grid">${(s.gpus || []).map((g) => card(`🎮 ${esc(g.name)}`, kv([['Üretici', esc(g.maker)], ['İşlemci', esc(g.proc)], ['Bellek', g.vram ? fmtBytes(g.vram) : ''],
    ['Sürücü', esc(g.driver)], ['Sürücü tarihi', esc(g.driverDate)], ['Ekran', g.res && g.res !== 'x' ? `${esc(g.res)} · ${g.hz} Hz · ${g.bits} bit` : '']]))).join('')}
    <div class="card" id="nvCard" hidden><h3>NVIDIA canlı</h3><div id="nvLive"></div></div></div>`;
  const b = s.board, bi = s.bios;
  $('#hw-board').innerHTML = `<div class="hw-grid">
    ${card('Anakart', kv([['Üretici', esc(b.maker)], ['Model', esc(b.product)], ['Sürüm', esc(b.version)], ['Seri no', esc(b.serial)], ['Sistem', esc(`${b.sysMaker} ${b.sysModel}`)], ['Tür', b.type === 2 ? 'Dizüstü' : b.type === 1 ? 'Masaüstü' : '']]))}
    ${card('BIOS / UEFI', kv([['Üretici', esc(bi.maker)], ['Sürüm', esc(bi.version)], ['Tarih', esc(bi.date)], ['SMBIOS', esc(bi.smbios)], ['Ürün yazılımı', esc(bi.firmware === 'UEFI' ? 'UEFI' : bi.firmware || '')]]))}
  </div>`;
}

setInterval(() => {
  if (!lastTick || !$('#hardware').classList.contains('active')) return;
  const el = $('#cpuClocks');
  if (el && !$('#hw-cpu').hidden) {
    const d = lastTick;
    const eff = d.freq && d.perf ? Math.round((d.freq * d.perf) / 100) : null;
    el.innerHTML = kv([['Etkin hız', MHz(eff)], ['Performans', d.perf ? `%${d.perf}` : '—'], ['Kullanım', `%${d.cpu}`], ...(d.sensors || []).filter((s) => s.t === 'Clock' && /core|cpu/i.test(s.n)).slice(0, 16).map((s) => [esc(s.n), MHz(s.v)])]);
  }
  const nv = lastTick.nvidia && lastTick.nvidia[0];
  if (nv && $('#nvCard')) {
    $('#nvCard').hidden = false;
    $('#nvLive').innerHTML = kv([['Sıcaklık', `<span class="${tempClass(nv.temp)}">${nv.temp} °C</span>`], ['Fan', `%${nv.fan}`], ['Kullanım', `%${nv.util}`], ['Çekirdek saati', nv.clock + ' MHz'], ['Bellek saati', nv.memClock + ' MHz'],
      ['Güç', nv.power ? `${nv.power.toFixed(0)} W / ${nv.powerLimit.toFixed(0)} W` : ''], ['VRAM', `${fmtBytes(nv.memUsed)} / ${fmtBytes(nv.memTotal)}`]]);
  }
}, 1000);

// ---------- sensörler ve fanlar ----------
let tools = null;
const UNIT = { Temperature: '°C', Fan: 'RPM', Control: '%', Power: 'W', Clock: 'MHz', Load: '%', Voltage: 'V' };
const TNAME = { Temperature: '🌡 Sıcaklıklar', Fan: '🌀 Fanlar', Control: '🎚 Fan kontrol yüzdesi', Power: '⚡ Güç', Clock: '⏱ Saat hızları', Load: '📊 Yük', Voltage: '🔋 Voltajlar' };

async function loadTools() {
  tools = await call('hw:tools');
  const t = tools;
  const toolRow = (k, desc) => {
    const x = t[k];
    return `<div class="item nochk"><div class="ico">${k === 'lhm' ? '🌡' : '🌀'}</div>
      <div class="info"><div class="name">${x.name} ${x.installed ? (x.running ? '<span class="tag ok">çalışıyor</span>' : '<span class="tag info">kurulu</span>') : '<span class="tag warn">kurulu değil</span>'}</div><div class="meta" title="${esc(desc)}">${esc(desc)}</div><div class="progress" data-prog="${k}"></div></div>
      <div></div>
      <div class="actions">${x.installed ? (x.running ? '' : `<button class="primary" data-launch="${k}">Başlat</button>`) : `<button class="primary" data-install="${k}">Kur (ücretsiz)</button>`}</div></div>`;
  };
  $('#sensorTools').innerHTML = `<div class="notice">
    <b>Sıcaklık ve fan sensörleri nasıl okunuyor?</b>
    <span class="muted">Windows, işlemci sıcaklığı ve fan hızlarını kendi başına paylaşmaz; bunlar için anakart yongalarına özel sürücü gerekir. Bu program açık kaynaklı <b>LibreHardwareMonitor</b> çalışırken onun sensörlerini okur (yönetici izni ister). NVIDIA ekran kartları doğrudan okunur${t.nvidia ? ' <span class="tag ok">NVIDIA bulundu</span>' : ''}.</span>
    <span class="muted"><b>Fan kontrolü:</b> fan hızını değiştirmek anakarta özel ve riskli olduğu için güvenli yol, bu işi yapan ücretsiz <b>FanControl</b> programıdır: eğrileri orada ayarlarsınız, hızları burada canlı görürsünüz.</span>
    ${toolRow('lhm', 'Sıcaklık, fan devri, voltaj ve güç sensörleri')}
    ${toolRow('fancontrol', 'Fan hızlarını sıcaklığa göre ayarlama (eğri, sabit hız)')}
  </div>`;
}
$('#sensorTools').addEventListener('click', async (e) => {
  const ins = e.target.closest('[data-install]'), lau = e.target.closest('[data-launch]');
  if (ins) {
    const k = ins.dataset.install;
    ins.disabled = true; ins.textContent = 'Kuruluyor…';
    const r = await call('hw:install', k);
    toast(r.ok ? `${tools[k].name} kuruldu.` : `Kurulamadı (kod ${r.code}).`, !r.ok);
    await loadTools();
  }
  if (lau) {
    const k = lau.dataset.launch;
    const r = await call('hw:launch', k);
    if (r.error) toast(r.error, true);
    else {
      toast(k === 'lhm' ? 'LibreHardwareMonitor başlatıldı. Yönetici iznini onaylayın; sensörler birkaç saniye içinde gelir.' : `${tools[k].name} başlatıldı.`);
      if (k === 'lhm') { await call('hw:stop'); setTimeout(() => call('hw:start'), 4000); }
      setTimeout(loadTools, 5000);
    }
  }
});
API.on('hw:install-progress', ({ key, text }) => { const el = $(`[data-prog="${key}"]`); if (el) el.textContent = text; });

function renderSensors() {
  const d = lastTick;
  if (!d) return;
  const rows = [...(d.sensors || [])];
  for (const nv of d.nvidia || []) {
    rows.push({ hw: nv.name, n: 'GPU sıcaklığı', t: 'Temperature', v: nv.temp, mn: 0, mx: 0 }, { hw: nv.name, n: 'GPU fanı', t: 'Control', v: nv.fan, mn: 0, mx: 0 },
      { hw: nv.name, n: 'GPU gücü', t: 'Power', v: nv.power, mn: 0, mx: 0 }, { hw: nv.name, n: 'GPU yükü', t: 'Load', v: nv.util, mn: 0, mx: 0 });
  }
  if (!rows.length) {
    $('#sensorList').innerHTML = `<div class="muted">Sensör verisi yok. ${tools && tools.lhm.running ? 'LibreHardwareMonitor çalışıyor; yönetici olarak açıldığından emin olun.' : 'Yukarıdan LibreHardwareMonitor\'ı kurup başlatın.'}</div>`;
    return;
  }
  const order = ['Temperature', 'Fan', 'Control', 'Load', 'Clock', 'Power', 'Voltage'];
  let html = '';
  for (const t of order) {
    const g = rows.filter((r) => r.t === t);
    if (!g.length) continue;
    html += `<div class="group-title">${TNAME[t]}</div><div class="sensor-row h"><span>Sensör</span><span>Değer</span><span>En düşük</span><span>En yüksek</span></div>`;
    html += g.map((r) => {
      const fmt = (v) => (v || v === 0 ? `${t === 'Fan' ? Math.round(v) : v} ${UNIT[t]}` : '—');
      return `<div class="sensor-row"><span title="${esc(r.hw)}">${esc(r.n)} <span class="muted">· ${esc(r.hw)}</span></span><span class="${t === 'Temperature' ? tempClass(r.v) : ''}">${fmt(r.v)}</span><span class="muted">${r.mn ? fmt(r.mn) : '—'}</span><span class="muted">${r.mx ? fmt(r.mx) : '—'}</span></div>`;
    }).join('');
  }
  $('#sensorList').innerHTML = html;
}

$$('[data-hw]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-hw]').forEach((x) => x.classList.toggle('active', x === b));
  for (const id of ['live', 'cpu', 'mem', 'gpu', 'board', 'sensors']) $('#hw-' + id).hidden = id !== b.dataset.hw;
  if (b.dataset.hw === 'sensors') { loadTools(); renderSensors(); }
  if (b.dataset.hw === 'live') Object.values(M).forEach((m) => m.spark.draw());
}));

onTab('hardware', async () => {
  buildMeters();
  try { hwStatic = await call('hw:static'); renderStatic(hwStatic); }
  catch (e) { $('#hw-cpu').innerHTML = `<div class="empty">Okunamadı: ${esc(e.message)}</div>`; }
});
window.addEventListener('tabchange', (e) => { e.detail === 'hardware' ? call('hw:start') : call('hw:stop'); });

// ---------- RGB ----------
const PRESETS = ['#ff0000', '#ff7a00', '#ffd400', '#00ff40', '#00e5ff', '#0050ff', '#8a2be2', '#ff00c8', '#ffffff'];
let rgbDevs = [];
const rgbSel = new Set();

async function loadRgb() {
  $('#rgbState').innerHTML = '<div class="spinner"></div>';
  const [st, r] = await Promise.all([call('hw:tools'), call('rgb:list')]);
  const o = st.openrgb;
  if (!r.connected) {
    $('#rgbControls').hidden = true; $('#rgbDevCard').hidden = true;
    $('#rgbState').innerHTML = `<div class="notice">
      <b>OpenRGB gerekli</b>
      <span class="muted">Klavye, fare ve diğer RGB cihazları markaya özel yazılımlarla yönetilir. Bu program, 500'den fazla cihazı (Razer, Logitech, Corsair, SteelSeries, HyperX, ASUS Aura, MSI Mystic Light, Gigabyte RGB Fusion, RAM'ler, LED şeritler…) destekleyen ücretsiz <b>OpenRGB</b> üzerinden ışıkları kontrol eder.</span>
      <span class="muted">Not: Razer Synapse, iCUE, G Hub gibi marka yazılımları açıkken cihazı kilitleyebilir; çakışırsa onları kapatın.</span>
      <div class="row">
        ${o.installed ? `<button class="primary" id="rgbStart">OpenRGB'yi başlat</button>` : `<button class="primary" id="rgbInstall">OpenRGB'yi kur (ücretsiz)</button>`}
        <button class="ghost" id="rgbRetry">⟳ Tekrar dene</button>
        <span class="progress" data-prog="openrgb"></span>
      </div>
      ${o.running ? '<span class="muted">OpenRGB açık ama SDK sunucusu kapalı görünüyor: OpenRGB\'de "SDK Server" sekmesinden <b>Start Server</b>\'a basın.</span>' : ''}
    </div>`;
    const ins = $('#rgbInstall'), stb = $('#rgbStart');
    if (ins) ins.onclick = async () => { ins.disabled = true; ins.textContent = 'Kuruluyor…'; const x = await call('hw:install', 'openrgb'); toast(x.ok ? 'OpenRGB kuruldu.' : 'Kurulamadı.', !x.ok); loadRgb(); };
    if (stb) stb.onclick = async () => { await call('hw:launch', 'openrgb'); toast('OpenRGB başlatılıyor, cihazlar taranıyor…'); setTimeout(loadRgb, 6000); };
    $('#rgbRetry').onclick = loadRgb;
    return;
  }
  rgbDevs = r.devices;
  $('#rgbState').innerHTML = `<div class="muted">✅ OpenRGB'ye bağlı · ${rgbDevs.length} cihaz</div>`;
  $('#rgbControls').hidden = false; $('#rgbDevCard').hidden = false;
  if (!rgbSel.size) rgbDevs.forEach((d) => rgbSel.add(d.idx));
  renderRgbDevs();
}
function renderRgbDevs() {
  $('#rgbDevices').innerHTML = rgbDevs.length ? rgbDevs.map((d) => `
    <div class="dev">
      <div class="ledprev" style="color:${d.preview[0] || '#000'};background:linear-gradient(135deg,${(d.preview.length > 1 ? d.preview : [d.preview[0] || '#000', d.preview[0] || '#000']).join(',')})"></div>
      <div class="info"><div class="name">${d.icon} ${esc(d.name)}</div><div class="meta">${esc(d.typeName)} · ${d.leds} LED${d.activeMode ? ' · mod: ' + esc(d.activeMode) : ''}${d.location ? ' · ' + esc(d.location) : ''}</div></div>
      <input type="color" data-devcolor="${d.idx}" value="${d.preview[0] || '#ffffff'}" title="Sadece bu cihaz">
      <label class="chk"><input type="checkbox" data-devsel="${d.idx}" ${rgbSel.has(d.idx) ? 'checked' : ''}> Seç</label>
    </div>`).join('') : '<div class="muted">OpenRGB hiç cihaz bulamadı. OpenRGB penceresinde cihazların göründüğünü kontrol edin.</div>';
}
$('#rgbDevices').addEventListener('change', async (e) => {
  const s = e.target.dataset.devsel, c = e.target.dataset.devcolor;
  if (s !== undefined) { e.target.checked ? rgbSel.add(+s) : rgbSel.delete(+s); $('#rgbAll').checked = rgbSel.size === rgbDevs.length; }
  if (c !== undefined) { await call('rgb:set', [+c], e.target.value, +$('#rgbBright').value); }
});
$('#rgbAll').onchange = (e) => { rgbSel.clear(); if (e.target.checked) rgbDevs.forEach((d) => rgbSel.add(d.idx)); renderRgbDevs(); };
$('#swatches').innerHTML = PRESETS.map((c) => `<button class="sw" style="background:${c}" data-sw="${c}" title="${c}"></button>`).join('');
$('#swatches').onclick = (e) => { const b = e.target.closest('[data-sw]'); if (b) { $('#rgbColor').value = b.dataset.sw; applyRgb(); } };
$('#rgbBright').oninput = (e) => ($('#rgbBrightV').textContent = '%' + e.target.value);
async function applyRgb() {
  if (!rgbSel.size) return toast('Önce cihaz seçin.', true);
  try { await call('rgb:set', [...rgbSel], $('#rgbColor').value, +$('#rgbBright').value); toast('Renk uygulandı.'); }
  catch (err) { toast('Uygulanamadı: ' + err.message, true); }
}
$('#rgbApply').onclick = applyRgb;
$('#rgbOff').onclick = async () => { await call('rgb:set', [...rgbSel], '#000000', 100); toast('Işıklar kapatıldı.'); };
$$('[data-fx]').forEach((b) => (b.onclick = async () => {
  if (!rgbSel.size) return toast('Önce cihaz seçin.', true);
  await call('rgb:effect', b.dataset.fx, [...rgbSel], $('#rgbColor').value, +$('#rgbBright').value);
  toast(`${b.textContent.trim()} efekti başladı.`);
}));
$('#rgbRefresh').onclick = loadRgb;
onTab('rgb', loadRgb);
