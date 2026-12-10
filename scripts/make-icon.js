// 256x256 PNG uygulama simgesi üretir (harici bağımlılık yok)
// Tasarım: mor-pembe degrade zemin, parlama, beyaz kart üzerinde renkli uygulama karoları ve yeşil "+" rozeti.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 256;
const px = new Float64Array(S * S * 4); // doğrusal olmayan, 0-1 arası RGBA

function rr(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

function blend(i, c, a) {
  const oa = px[i + 3], na = a + oa * (1 - a);
  if (na <= 0) return;
  for (let k = 0; k < 3; k++) px[i + k] = (c[k] * a + px[i + k] * oa * (1 - a)) / na;
  px[i + 3] = na;
}

// şekli 4x4 örnekleyerek kenar yumuşatmalı boyar; color(x,y) -> [r,g,b], alpha çarpanı
function paint(test, color, alpha = 1) {
  const n = 4;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let hit = 0;
    for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) if (test(x + (sx + 0.5) / n, y + (sy + 0.5) / n)) hit++;
    if (!hit) continue;
    const c = typeof color === 'function' ? color(x, y) : color;
    const a = (typeof alpha === 'function' ? alpha(x, y) : alpha) * hit / (n * n);
    blend((y * S + x) * 4, c, a);
  }
}

// yumuşak gölge (bulanık dikdörtgen)
function shadow(x0, y0, x1, y1, r, blur, a) {
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
    const d = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) - r;
    if (d > blur) continue;
    const t = d <= 0 ? 1 : 1 - d / blur;
    blend((y * S + x) * 4, [0.08, 0.02, 0.2], a * t * t);
  }
}

const c1 = hex('#4f46e5'), c2 = hex('#9333ea'), c3 = hex('#ec4899');
// zemin
paint((x, y) => rr(x, y, 8, 8, 248, 248, 56), (x, y) => {
  const t = (x * 0.55 + y * 0.45) / S;
  return t < 0.55 ? mix(c1, c2, t / 0.55) : mix(c2, c3, (t - 0.55) / 0.45);
});
// üst parlama
paint((x, y) => rr(x, y, 8, 8, 248, 248, 56) && y < 120, [1, 1, 1], (x, y) => 0.16 * (1 - y / 120));
// ince iç kenar
paint((x, y) => rr(x, y, 8, 8, 248, 248, 56) && !rr(x, y, 11, 11, 245, 245, 53), [1, 1, 1], 0.18);

// kart gölgesi ve kart
shadow(52, 62, 204, 212, 26, 18, 0.45);
paint((x, y) => rr(x, y, 50, 50, 206, 206, 28), (x, y) => mix(hex('#ffffff'), hex('#eef0ff'), y / S));

// karolar
const tile = (x0, y0, a, b) => paint((x, y) => rr(x, y, x0, y0, x0 + 58, y0 + 58, 15), (x, y) => mix(hex(a), hex(b), ((x - x0) + (y - y0)) / 116));
tile(68, 68, '#22d3ee', '#3b82f6');
tile(132, 68, '#fbbf24', '#f97316');
tile(68, 132, '#a78bfa', '#ec4899');

// rozet: yeşil daire + beyaz artı
shadow(140, 144, 206, 210, 33, 10, 0.35);
paint((x, y) => (x - 170) ** 2 + (y - 170) ** 2 <= 36 * 36, (x, y) => mix(hex('#4ade80'), hex('#059669'), (y - 134) / 72));
paint((x, y) => (x - 170) ** 2 + (y - 170) ** 2 <= 36 * 36 && y < 160, [1, 1, 1], 0.18);
paint((x, y) => rr(x, y, 150, 163, 190, 177, 7), [1, 1, 1]);
paint((x, y) => rr(x, y, 163, 150, 177, 190, 7), [1, 1, 1]);

// PNG kodla
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  for (let x = 0; x < S; x++) for (let k = 0; k < 4; k++) raw[y * (S * 4 + 1) + 1 + x * 4 + k] = Math.round(Math.min(1, Math.max(0, px[(y * S + x) * 4 + k])) * 255);
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
const out = path.join(__dirname, '..', 'build', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('icon ->', out);
