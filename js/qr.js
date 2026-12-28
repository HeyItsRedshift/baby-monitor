// QR code maker for short links: byte mode, medium error correction, versions 1 to 9.
// Returns a square array of rows, true = dark.

const TOTAL = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292];
const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5];
const ALIGN = [0, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];

function times(x, y) { // multiply in GF(256)
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function divisor(degree) {
  const out = new Array(degree - 1).fill(0).concat(1);
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      out[j] = times(out[j], root);
      if (j + 1 < degree) out[j] ^= out[j + 1];
    }
    root = times(root, 2);
  }
  return out;
}

function remainder(data, div) {
  const out = div.map(() => 0);
  for (const b of data) {
    const f = b ^ out.shift();
    out.push(0);
    div.forEach((c, i) => { out[i] ^= times(c, f); });
  }
  return out;
}

export function qr(textIn) {
  const bytes = Array.from(new TextEncoder().encode(textIn));
  let v = 1;
  while (v <= 9 && bytes.length > TOTAL[v] - ECC[v] * BLOCKS[v] - 2) v++;
  if (v > 9) throw new Error('Link too long for a QR code');
  const size = v * 4 + 17;
  const room = TOTAL[v] - ECC[v] * BLOCKS[v];

  // data bits
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(4, 4);
  put(bytes.length, 8);
  bytes.forEach(b => put(b, 8));
  put(0, Math.min(4, room * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < room; pad ^= 0xec ^ 0x11) data.push(pad);

  // split into blocks, add error correction, interleave
  const n = BLOCKS[v];
  const short = n - (TOTAL[v] % n);
  const shortLen = Math.floor(TOTAL[v] / n) - ECC[v];
  const div = divisor(ECC[v]);
  const blocks = [];
  for (let i = 0, at = 0; i < n; i++) {
    const d = data.slice(at, at + shortLen + (i < short ? 0 : 1));
    at += d.length;
    blocks.push({ d, e: remainder(d, div) });
  }
  const all = [];
  for (let i = 0; i <= shortLen; i++) blocks.forEach(b => { if (i < b.d.length) all.push(b.d[i]); });
  for (let i = 0; i < ECC[v]; i++) blocks.forEach(b => all.push(b.e[i]));

  // fixed patterns
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < size && y < size) { m[y][x] = on; fixed[y][x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  [[3, 3], [size - 4, 3], [3, size - 4]].forEach(c => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const r = Math.max(Math.abs(dx), Math.abs(dy));
      set(c[0] + dx, c[1] + dy, r !== 2 && r !== 4);
    }
  });
  const a = ALIGN[v];
  a.forEach((y, i) => a.forEach((x, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === a.length - 1) || (i === a.length - 1 && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }));

  function format(mask) { // medium error correction = 00
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((mask << 10) | rem) ^ 0x5412;
    const bit = i => ((f >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  }
  format(0);
  if (v >= 7) {
    let rem = v;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const f = (v << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const on = ((f >>> i) & 1) === 1, x = size - 11 + (i % 3), y = Math.floor(i / 3);
      set(x, y, on); set(y, x, on);
    }
  }

  // data, in the zigzag
  let k = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - i : i;
      if (!fixed[y][x] && k < all.length * 8) { m[y][x] = ((all[k >>> 3] >>> (7 - (k & 7))) & 1) === 1; k++; }
    }
  }

  // pick the mask that scans best
  const MASKS = [
    (x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => ((x * y) % 2) + ((x * y) % 3),
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2
  ];
  const flip = f => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && f(x, y) === 0) m[y][x] = !m[y][x]; };
  let best = 0, low = Infinity;
  MASKS.forEach((f, i) => {
    flip(f); format(i);
    const p = penalty(m, size);
    if (p < low) { low = p; best = i; }
    flip(f);
  });
  flip(MASKS[best]);
  format(best);
  return m;
}

function penalty(m, size) {
  let p = 0, dark = 0;
  const lines = m.map(r => r.map(c => (c ? '1' : '0')).join(''));
  for (let x = 0; x < size; x++) lines.push(m.map(r => (r[x] ? '1' : '0')).join(''));
  lines.forEach(s => {
    (s.match(/0{5,}|1{5,}/g) || []).forEach(r => { p += r.length - 2; });
    for (let i = 0; i + 11 <= s.length; i++) {
      const w = s.substr(i, 11);
      if (w === '10111010000' || w === '00001011101') p += 40;
    }
  });
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (m[y][x]) dark++;
    if (y && x && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3;
  }
  return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}

export function drawQr(canvas, textIn) {
  const m = qr(textIn), quiet = 3, scale = 8, n = m.length + quiet * 2;
  canvas.width = canvas.height = n * scale;
  const c = canvas.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.fillStyle = '#17100e';
  m.forEach((row, y) => row.forEach((on, x) => { if (on) c.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale); }));
}
