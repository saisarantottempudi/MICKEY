// Generates the app icons with no dependencies (node:zlib only). Run: node scripts/make-icons.mjs
// Art: "the horizon" — a bottle-green tile with the 90-day forecast line in mist, dipping to its
// lowest point, which is marked in marigold (the same mark the Home chart uses). Matches the
// sidebar brand mark (green tile + marigold dot).
//   any       rounded tile on transparency (Android/desktop launchers)
//   maskable  full-bleed tile, art inside the 80% safe-zone circle (launcher applies its own mask)
//   apple     full-bleed opaque tile (iOS rounds the corners itself)
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(out, { recursive: true });

const GREEN = [91, 31, 168];     // --accent  #17604d
const MIST = [239, 234, 250];   // --bg      #f1f4f2
const MARIGOLD = [232, 163, 23]; // --marigold #e8a317

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

// Forecast line in art space [-1, 1] (y down): Catmull-Rom through a few points — starts mid-left,
// dips to its lowest point, then recovers higher on the right.
const PTS = [[-0.8, -0.06], [-0.56, -0.18], [-0.3, 0.08], [-0.06, 0.3], [0.2, 0.12], [0.44, 0.18], [0.8, -0.3]];
const LINE = [];
for (let i = 0; i < PTS.length - 1; i++) {
  const p0 = PTS[Math.max(0, i - 1)]; const p1 = PTS[i]; const p2 = PTS[i + 1]; const p3 = PTS[Math.min(PTS.length - 1, i + 2)];
  for (let s = 0; s < 16; s++) {
    const t = s / 16; const t2 = t * t; const t3 = t2 * t;
    LINE.push([0, 1].map((k) => 0.5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)));
  }
}
LINE.push(PTS[PTS.length - 1]);
const LOW = LINE.reduce((a, b) => (b[1] > a[1] ? b : a));

function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax; const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
const lineDist = (x, y) => {
  let d = Infinity;
  for (let i = 1; i < LINE.length; i++) d = Math.min(d, segDist(x, y, LINE[i - 1], LINE[i]));
  return d;
};

// Colour + alpha at a point in tile space [-1, 1]; `art` scales the drawing, `corner` rounds the tile.
function sample(x, y, art, corner) {
  if (corner > 0) {
    const k = 1 - corner;
    const qx = Math.max(Math.abs(x) - k, 0); const qy = Math.max(Math.abs(y) - k, 0);
    if (Math.hypot(qx, qy) > corner) return null;
  }
  const ax = x / art; const ay = y / art;
  const dot = Math.hypot(ax - LOW[0], ay - LOW[1]);
  if (dot <= 0.15) return MARIGOLD;
  if (dot <= 0.23) return groundAt(ay); // halo: tile colour around the dot
  if (lineDist(ax, ay) <= 0.075) return MIST;
  return groundAt(ay);
}
const groundAt = () => GREEN;

function png(size, { art, corner, alpha }) {
  const ch = alpha ? 4 : 3;
  const raw = Buffer.alloc((size * ch + 1) * size);
  const S = 4; // 4x4 supersampling for smooth edges
  for (let y = 0; y < size; y++) {
    const row = y * (size * ch + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const tx = ((x + (sx + 0.5) / S) / size) * 2 - 1;
        const ty = ((y + (sy + 0.5) / S) / size) * 2 - 1;
        const c = sample(tx, ty, art, corner);
        if (!c) continue;
        r += c[0]; g += c[1]; b += c[2]; a++;
      }
      const o = row + 1 + x * ch;
      if (alpha) {
        raw[o] = a ? Math.round(r / a) : 0; raw[o + 1] = a ? Math.round(g / a) : 0; raw[o + 2] = a ? Math.round(b / a) : 0;
        raw[o + 3] = Math.round((a / (S * S)) * 255);
      } else {
        const n = S * S; // opaque: no transparent samples exist (corner 0)
        raw[o] = Math.round(r / n); raw[o + 1] = Math.round(g / n); raw[o + 2] = Math.round(b / n);
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2; // 8-bit RGBA / RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const files = [
  ['icon-192.png', 192, { art: 0.86, corner: 0.36, alpha: true }],
  ['icon-512.png', 512, { art: 0.86, corner: 0.36, alpha: true }],
  // Maskable safe zone: a circle of radius 0.8 (40% of the size). The art's farthest point
  // (line ends at |x| 0.8, |y| 0.36) scaled by 0.7 stays at ~0.6 from centre.
  ['icon-maskable-512.png', 512, { art: 0.7, corner: 0, alpha: false }],
  ['apple-touch-icon.png', 180, { art: 0.82, corner: 0, alpha: false }],
];
for (const [name, size, opts] of files) writeFileSync(join(out, name), png(size, opts));
console.log('wrote', files.map((f) => f[0]).join(', '));
