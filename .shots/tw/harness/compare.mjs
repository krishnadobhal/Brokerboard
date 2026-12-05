// usage: node compare.mjs <beforeDir> <afterDir> <outDiffDir>
// per-pixel colour tolerance (pixelmatch threshold) = 0.1. FAIL: >0.1% differing px, any 8-connected region bbox > 5x5, missing file, size mismatch.
import fs from 'fs';
import path from 'path';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

const [bdir, adir, odir] = process.argv.slice(2);
fs.mkdirSync(odir, { recursive: true });
const rows = [];
for (const f of fs.readdirSync(bdir).filter((x) => x.endsWith('.png')).sort()) {
  const row = { name: f, pct: null, region: '-', pass: false, note: '' };
  rows.push(row);
  if (!fs.existsSync(path.join(adir, f))) { row.note = 'MISSING after'; continue; }
  const a = PNG.sync.read(fs.readFileSync(path.join(bdir, f)));
  const b = PNG.sync.read(fs.readFileSync(path.join(adir, f)));
  if (a.width !== b.width || a.height !== b.height) { row.note = `SIZE ${a.width}x${a.height} vs ${b.width}x${b.height}`; continue; }
  const { width: w, height: h } = a;
  const diff = new PNG({ width: w, height: h });
  const n = pixelmatch(a.data, b.data, diff.data, w, h, { threshold: 0.1 });
  fs.writeFileSync(path.join(odir, f), PNG.sync.write(diff));
  // 8-connected components over diff pixels (red marker pixels written by pixelmatch: r=255,g=0,b=0)
  const hit = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) hit[i] = diff.data[i * 4] === 255 && diff.data[i * 4 + 1] === 0 && diff.data[i * 4 + 2] === 0 ? 1 : 0;
  let maxW = 0, maxH = 0;
  const stack = [];
  for (let s = 0; s < w * h; s++) {
    if (hit[s] !== 1) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    hit[s] = 2; stack.push(s);
    while (stack.length) {
      const p = stack.pop(); const x = p % w, y = (p / w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (hit[q] === 1) { hit[q] = 2; stack.push(q); }
      }
    }
    const rw = x1 - x0 + 1, rh = y1 - y0 + 1;
    if (rw * rh > maxW * maxH) { maxW = rw; maxH = rh; }
  }
  row.pct = (n / (w * h)) * 100;
  row.region = n ? `${maxW}x${maxH}` : '0x0';
  row.pass = row.pct <= 0.1 && maxW <= 5 && maxH <= 5;
}
console.log('name'.padEnd(40), 'diff%'.padStart(8), 'largest region'.padStart(15), 'result');
for (const r of rows) console.log(r.name.padEnd(40), (r.pct == null ? '-' : r.pct.toFixed(3)).padStart(8), r.region.padStart(15), r.pass ? 'PASS' : `FAIL ${r.note}`);
fs.writeFileSync(path.join(odir, 'summary.json'), JSON.stringify(rows, null, 2));
const fails = rows.filter((r) => !r.pass).length;
console.log(`${rows.length - fails}/${rows.length} pass`);
process.exit(fails ? 1 : 0);
