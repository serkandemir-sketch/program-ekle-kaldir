// 256x256 PNG uygulama simgesi üretir (harici bağımlılık yok)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 256;
const px = Buffer.alloc(S * S * 4);

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function set(x, y, r, g, b, a) {
  const i = (y * S + x) * 4;
  const A = a / 255, inv = 1 - A, oa = px[i + 3] / 255;
  px[i] = r * A + px[i] * inv;
  px[i + 1] = g * A + px[i + 1] * inv;
  px[i + 2] = b * A + px[i + 2] * inv;
  px[i + 3] = Math.min(255, (A + oa * inv) * 255);
}

// supersampled shape painter
function paint(test, color) {
  const n = 4;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let hit = 0;
    for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) {
      if (test(x + (sx + 0.5) / n, y + (sy + 0.5) / n)) hit++;
    }
    if (hit) {
      const c = typeof color === 'function' ? color(x, y) : color;
      set(x, y, c[0], c[1], c[2], Math.round(255 * hit / (n * n)));
    }
  }
}

// background: gradient rounded square
paint((x, y) => inRoundRect(x, y, 8, 8, 248, 248, 52), (x, y) => {
  const t = (x + y) / (2 * S);
  return [Math.round(37 + (124 - 37) * t), Math.round(99 + (58 - 99) * t), Math.round(235 + (237 - 235) * t)];
});

// four tiles (app grid), bottom-right tile is a "+/-" badge
const W = [255, 255, 255];
paint((x, y) => inRoundRect(x, y, 52, 52, 120, 120, 14), W);
paint((x, y) => inRoundRect(x, y, 136, 52, 204, 120, 14), W);
paint((x, y) => inRoundRect(x, y, 52, 136, 120, 204, 14), W);
// badge circle
paint((x, y) => (x - 170) ** 2 + (y - 170) ** 2 <= 40 * 40, [34, 197, 94]);
paint((x, y) => inRoundRect(x, y, 148, 163, 192, 177, 6), W);
paint((x, y) => inRoundRect(x, y, 163, 148, 177, 192, 6), W);

// encode PNG
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(__dirname, '..', 'build', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('icon ->', out);
