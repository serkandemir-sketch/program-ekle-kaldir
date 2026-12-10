// OpenRGB SDK istemcisi (yerel sunucu, 127.0.0.1:6742). Klavye, fare, RAM, anakart, ekran kartı ışıklarını yönetir.
// OpenRGB çok sayıda markayı (Razer, Logitech, Corsair, ASUS Aura, MSI, SteelSeries, HyperX...) tek protokolde toplar.
const net = require('net');

const PORT = 6742;
const PKT = { COUNT: 0, DATA: 1, NAME: 50, UPDATELEDS: 1050, CUSTOM: 1100 };
const TYPES = ['Anakart', 'RAM', 'Ekran kartı', 'Soğutucu', 'LED şerit', 'Klavye', 'Fare', 'Mousepad', 'Kulaklık', 'Kulaklık standı', 'Oyun kolu', 'Lamba', 'Hoparlör', 'Sanal', 'Depolama', 'Kasa', 'Mikrofon', 'Aksesuar', 'Tuş takımı', 'Dizüstü', 'Monitör', 'Diğer'];
const TYPE_ICON = ['🧩', '🧠', '🎮', '❄', '💡', '⌨', '🖱', '🟫', '🎧', '🎧', '🎮', '💡', '🔊', '✨', '💾', '🖥', '🎤', '🔌', '⌨', '💻', '🖥', '•'];

class Client {
  constructor() { this.sock = null; this.buf = Buffer.alloc(0); this.waiters = []; }
  connect() {
    return new Promise((resolve, reject) => {
      const s = net.createConnection({ host: '127.0.0.1', port: PORT });
      const t = setTimeout(() => { s.destroy(); reject(new Error('timeout')); }, 1500);
      s.once('connect', () => { clearTimeout(t); this.sock = s; resolve(); });
      s.once('error', (e) => { clearTimeout(t); reject(e); });
      s.on('data', (d) => this.onData(d));
      s.on('close', () => { this.sock = null; this.waiters.forEach((w) => w.reject(new Error('closed'))); this.waiters = []; });
    });
  }
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 16) {
      const size = this.buf.readUInt32LE(12);
      if (this.buf.length < 16 + size) break;
      const id = this.buf.readUInt32LE(8);
      const payload = this.buf.subarray(16, 16 + size);
      this.buf = this.buf.subarray(16 + size);
      const i = this.waiters.findIndex((w) => w.id === id);
      if (i >= 0) { const [w] = this.waiters.splice(i, 1); w.resolve(payload); }
    }
  }
  send(dev, id, payload = Buffer.alloc(0)) {
    const h = Buffer.alloc(16);
    h.write('ORGB', 0, 'ascii'); h.writeUInt32LE(dev, 4); h.writeUInt32LE(id, 8); h.writeUInt32LE(payload.length, 12);
    this.sock.write(Buffer.concat([h, payload]));
  }
  request(dev, id, payload) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('yanıt yok')), 3000);
      this.waiters.push({ id, resolve: (p) => { clearTimeout(t); resolve(p); }, reject });
      this.send(dev, id, payload);
    });
  }
  close() { try { this.sock && this.sock.end(); } catch {} this.sock = null; }
}

// protokol sürüm 0 denetleyici verisini çözer (ad, tür, LED sayısı, mevcut renkler)
function parseController(b) {
  let o = 4; // data_size
  const u16 = () => { const v = b.readUInt16LE(o); o += 2; return v; };
  const u32 = () => { const v = b.readUInt32LE(o); o += 4; return v; };
  const i32 = () => { const v = b.readInt32LE(o); o += 4; return v; };
  const str = () => { const n = u16(); const s = b.toString('utf8', o, o + Math.max(0, n - 1)); o += n; return s; };
  const type = i32();
  const name = str(); const desc = str(); str(); str(); const loc = str();
  const nModes = u16(); const active = i32();
  const modes = [];
  for (let i = 0; i < nModes; i++) {
    const mn = str(); o += 4 * 9; const nc = u16(); o += 4 * nc; modes.push(mn);
  }
  const nZones = u16();
  const zones = [];
  for (let i = 0; i < nZones; i++) {
    const zn = str(); i32(); u32(); u32(); const cnt = u32(); const ml = u16(); o += ml; zones.push({ name: zn, leds: cnt });
  }
  const nLeds = u16();
  for (let i = 0; i < nLeds; i++) { str(); u32(); }
  const nColors = u16();
  const colors = [];
  for (let i = 0; i < nColors; i++) colors.push(u32());
  return { type, typeName: TYPES[type] || 'Diğer', icon: TYPE_ICON[type] || '•', name, desc, location: loc, modes, activeMode: modes[active] || '', zones, leds: nColors, colors };
}

const toHex = (c) => '#' + [c & 255, (c >> 8) & 255, (c >> 16) & 255].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromRGB = (r, g, b) => (r & 255) | ((g & 255) << 8) | ((b & 255) << 16);

let client = null;
let devices = [];
let effect = null;

async function ensure() {
  if (client && client.sock) return client;
  client = new Client();
  await client.connect();
  const nm = Buffer.from('Program Ekle Kaldir\0', 'utf8');
  client.send(0, PKT.NAME, nm);
  return client;
}

async function list() {
  const c = await ensure();
  const count = (await c.request(0, PKT.COUNT)).readUInt32LE(0);
  devices = [];
  for (let i = 0; i < count; i++) {
    const v = Buffer.alloc(4); v.writeUInt32LE(0);
    try {
      const d = parseController(await c.request(i, PKT.DATA, v));
      // önizleme için en fazla 12 renk örneği
      const step = Math.max(1, Math.floor(d.colors.length / 12));
      devices.push({ idx: i, ...d, preview: d.colors.filter((_, k) => k % step === 0).slice(0, 12).map(toHex), colors: undefined });
    } catch {}
  }
  return devices;
}

function setDeviceColor(c, idx, color, custom = true) {
  const d = devices.find((x) => x.idx === idx);
  if (!d || !d.leds) return;
  if (custom) c.send(idx, PKT.CUSTOM);
  const p = Buffer.alloc(4 + 2 + 4 * d.leds);
  p.writeUInt32LE(p.length, 0); p.writeUInt16LE(d.leds, 4);
  for (let i = 0; i < d.leds; i++) p.writeUInt32LE(typeof color === 'function' ? color(i, d.leds) : color, 6 + 4 * i);
  c.send(idx, PKT.UPDATELEDS, p);
}

function parseHex(h, bright = 100) {
  const n = parseInt(h.replace('#', ''), 16);
  const k = bright / 100;
  return fromRGB(Math.round(((n >> 16) & 255) * k), Math.round(((n >> 8) & 255) * k), Math.round((n & 255) * k));
}

function hsv(h, s, v) {
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(Math.min(k, 4 - k, 1), 0); };
  return fromRGB(Math.round(f(5) * 255), Math.round(f(3) * 255), Math.round(f(1) * 255));
}

function stopEffect() { if (effect) { clearInterval(effect); effect = null; } }

async function startEffect(kind, targets, hex, bright) {
  stopEffect();
  const c = await ensure();
  targets.forEach((idx) => c.send(idx, PKT.CUSTOM));
  let t = 0;
  const k = bright / 100;
  effect = setInterval(() => {
    if (!c.sock) return stopEffect();
    t += 1;
    for (const idx of targets) {
      if (kind === 'rainbow') setDeviceColor(c, idx, (i, n) => hsv((t * 4 + (360 * i) / Math.max(1, n)) % 360, 1, k), false);
      else if (kind === 'cycle') setDeviceColor(c, idx, hsv((t * 3) % 360, 1, k), false);
      else if (kind === 'breath') {
        const base = parseHex(hex, 100);
        const a = (0.15 + 0.85 * (0.5 + 0.5 * Math.sin(t / 8))) * k;
        setDeviceColor(c, idx, fromRGB((base & 255) * a, ((base >> 8) & 255) * a, ((base >> 16) & 255) * a), false);
      }
    }
  }, 50);
}

function register(ipcMain) {
  ipcMain.handle('rgb:list', async () => {
    try { return { connected: true, devices: await list() }; }
    catch (e) { client = null; return { connected: false, error: e.code === 'ECONNREFUSED' ? 'OpenRGB SDK sunucusu çalışmıyor.' : e.message }; }
  });
  ipcMain.handle('rgb:set', async (_e, targets, hex, bright = 100) => {
    stopEffect();
    const c = await ensure();
    const col = parseHex(hex, bright);
    for (const idx of targets) setDeviceColor(c, idx, col);
    return true;
  });
  ipcMain.handle('rgb:effect', async (_e, kind, targets, hex, bright = 100) => { await startEffect(kind, targets, hex, bright); return true; });
  ipcMain.handle('rgb:stop-effect', () => { stopEffect(); return true; });
}

module.exports = { register, stopEffect };
