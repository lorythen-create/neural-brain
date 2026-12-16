import zlib from "node:zlib";

function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function dir3(r) {
  let x, y, z, l;
  do { x = r() * 2 - 1; y = r() * 2 - 1; z = r() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 0.0001);
  l = Math.sqrt(l);
  return [x / l, y / l, z / l];
}
function wr(x, y, z) {
  const a = Math.sin(x * 9 + Math.sin(z * 6) * 1.5) * Math.sin(z * 8 + Math.sin(y * 7) * 1.4);
  const b = Math.sin(y * 11 + Math.sin(x * 5) * 1.3);
  const c = Math.sin(x * 3.1 + Math.sin(y * 2.3 + z * 1.7)) * 0.5 + Math.sin(y * 4.7 + Math.sin(z * 3.3 + x * 2.1)) * 0.3;
  return a * 0.5 + b * 0.35 + c * 0.4;
}
function hemiMap(h, dx, dy, dz) {
  let ax = 0.52, ay = 0.62, az = 0.98;
  if (dy < 0) ay *= 1 + 0.3 * dy;
  ax *= 1 - 0.16 * Math.max(0, dz);
  ay *= 1 + 0.1 * (1 - dz * dz);
  if (dy < -0.1 && h * dx > 0.15 && dz > -0.35 && dz < 0.6) ax *= 1.12;
  return [ax * dx, ay * dy, az * dz];
}
function brainPoints(nHemi, nCereb, nStem, nInner, seed) {
  const r = rng(seed);
  const P = [];
  const push = (x, y, z, inner) => P.push({ x, y: y + 0.28, z, inner: inner ? 1 : 0, t: r() });
  for (let h = -1; h <= 1; h += 2) {
    let made = 0;
    while (made < nHemi) {
      const [dx, dy, dz] = dir3(r);
      if (h * dx < -0.55 && r() > 0.15) continue;
      const [lx, ly, lz] = hemiMap(h, dx, dy, dz);
      const cx = h * 0.54;
      const s = 1 + 0.055 * wr(cx + lx, ly, lz);
      push(cx + lx * s, ly * s, lz * s, false);
      made++;
    }
    for (let i = 0; i < Math.round(nHemi * 0.28); i++) {
      const [dx, dy, dz] = dir3(r);
      if (dy > 0.55) continue;
      const lx = 0.3 * dx, ly = 0.19 * dy, lz = 0.52 * dz;
      const cx = h * 0.78, cy = -0.3, cz = 0.12;
      const s = 1 + 0.055 * wr(cx + lx, cy + ly, cz + lz);
      push(cx + lx * s, cy + ly * s, cz + lz * s, false);
    }
    let inn = 0;
    while (inn < nInner) {
      const [dx, dy, dz] = dir3(r);
      const k = Math.cbrt(r()) * 0.88;
      const [lx, ly, lz] = hemiMap(h, dx, dy, dz);
      push(h * 0.54 + lx * k, ly * k, lz * k, true);
      inn++;
    }
  }
  for (let i = 0; i < nCereb; i++) {
    const [dx, dy, dz] = dir3(r);
    const s = 1 + 0.05 * Math.sin(46 * dy + 3 * dx);
    push(0.5 * dx * s, -0.42 + 0.27 * dy * s, -0.72 + 0.31 * dz * s, false);
  }
  for (let i = 0; i < nStem; i++) {
    const t = r(), a = r() * Math.PI * 2, rad = 0.11 * (1 - 0.3 * t);
    push(rad * Math.cos(a), -0.5 - 0.5 * t, -0.38 - 0.12 * t + rad * Math.sin(a), false);
  }
  return P;
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function png(w, h, rgb) {
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    Buffer.from(rgb.buffer, y * w * 3, w * 3).copy(raw, y * stride + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))
  ]);
}
function boxBlur(src, w, h, r) {
  if (r < 1) return Float32Array.from(src);
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / (2 * r + 1);
      sum += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / (2 * r + 1);
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
function blur(src, w, h, r) {
  let a = boxBlur(src, w, h, r);
  a = boxBlur(a, w, h, r);
  a = boxBlur(a, w, h, r);
  let m = 0;
  for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
  for (let i = 0; i < a.length; i++) a[i] /= m || 1;
  return a;
}
function render(size) {
  const pts = brainPoints(9000, 3500, 800, 0, 7).filter((p) => !p.inner);
  let zmin = 9, zmax = -9, ymin = 9, ymax = -9;
  pts.forEach((p) => {
    zmin = Math.min(zmin, p.z); zmax = Math.max(zmax, p.z);
    ymin = Math.min(ymin, p.y); ymax = Math.max(ymax, p.y);
  });
  const zc = (zmin + zmax) / 2, yc = (ymin + ymax) / 2;
  const s = (size * 0.6) / (zmax - zmin);
  const dens = new Float32Array(size * size);
  pts.forEach((p) => {
    const x = Math.round(size / 2 + (p.z - zc) * s);
    const y = Math.round(size / 2 - (p.y - yc) * s);
    if (x >= 0 && x < size && y >= 0 && y < size) dens[y * size + x] += 1;
  });
  const k = size / 512;
  const core = blur(dens, size, size, Math.max(1, Math.round(1 * k)));
  const glow = blur(dens, size, size, Math.max(1, Math.round(5 * k)));
  const halo = blur(dens, size, size, Math.max(2, Math.round(16 * k)));
  const rgb = new Uint8ClampedArray(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const r = Math.hypot(x - size / 2, y - size / 2) / (size / 2);
      const v = Math.pow(Math.max(0, 1 - r), 2);
      const c = core[i], g = glow[i], h = halo[i];
      rgb[i * 3] = 5 + v * 6 + h * 20 + g * 40 + c * 230;
      rgb[i * 3 + 1] = 8 + v * 18 + h * 70 + g * 150 + c * 240;
      rgb[i * 3 + 2] = 28 + v * 50 + h * 170 + g * 255 + c * 255;
    }
  }
  return png(size, size, rgb);
}

const cache = {};
export default function handler(req, res) {
  const q = parseInt(req.query && req.query.size) || 192;
  const size = [180, 192, 512].includes(q) ? q : 192;
  if (!cache[size]) cache[size] = render(size);
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.status(200).send(cache[size]);
}
