// Tour line engine: elevation, hazard and route finding. Plain code, no server and no AI.
// Runs in a web worker (worker.js) and in Node (tests). Grid is UTM zone 10N, 5 m cells; routes use 10 m cells.
(function (G) {
'use strict';
const C = 5, STEEP = 30, STEEP_MAX = 60, ALPHA = 24, FT = 3.28084;
const MAX_KM2 = 300, S3 = 'https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/';
const DIRS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
// Same elevation bands as the forecast map: treeline is an estimate, so bands overlap on purpose.
const LOW = { lower: 0, middle: 7000, upper: 8000 }, HIGH = { lower: 8000, middle: 9000, upper: 20000 };
const F = { STEEP: 1, PROBLEM: 2, RUNOUT: 4, OVERHEAD: 8, WATER: 16, OUTSIDE: 32 };
const fail = (m, at) => { const e = Error(m); e.plain = true; e.at = at; throw e; };

// ---------- UTM (GRS80) ----------
const a0 = 6378137, f0 = 1 / 298.257222101, k0 = 0.9996, e2 = f0 * (2 - f0), ep2 = e2 / (1 - e2), R = Math.PI / 180;
function toUTM(lon, lat, zone = 10) {
  const l0 = (zone * 6 - 183) * R, p = lat * R, l = lon * R - l0, s = Math.sin(p), c = Math.cos(p), t = Math.tan(p);
  const N = a0 / Math.sqrt(1 - e2 * s * s), T = t * t, K = ep2 * c * c, A = l * c;
  const M = a0 * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * p - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * p)
    + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * p) - 35 * e2 ** 3 / 3072 * Math.sin(6 * p));
  return [500000 + k0 * N * (A + (1 - T + K) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * K - 58 * ep2) * A ** 5 / 120),
    k0 * (M + N * t * (A * A / 2 + (5 - T + 9 * K + 4 * K * K) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * K - 330 * ep2) * A ** 6 / 720))];
}
function toLL(x, y, zone = 10) {
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2)), mu = y / k0 / (a0 * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256));
  const p = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + 151 * e1 ** 3 / 96 * Math.sin(6 * mu) + 1097 * e1 ** 4 / 512 * Math.sin(8 * mu);
  const s = Math.sin(p), c = Math.cos(p), t = Math.tan(p), N = a0 / Math.sqrt(1 - e2 * s * s), T = t * t, K = ep2 * c * c, Q = a0 * (1 - e2) / (1 - e2 * s * s) ** 1.5, D = (x - 500000) / (N * k0);
  const lat = p - N * t / Q * (D * D / 2 - (5 + 3 * T + 10 * K - 4 * K * K - 9 * ep2) * D ** 4 / 24 + (61 + 90 * T + 298 * K + 45 * T * T - 252 * ep2 - 3 * K * K) * D ** 6 / 720);
  const lon = (D - (1 + 2 * T + K) * D ** 3 / 6 + (5 - 2 * K + 28 * T - 3 * K * K + 8 * ep2 + 24 * T * T) * D ** 5 / 120) / c;
  return [lon / R + zone * 6 - 183, lat / R];
}

// ---------- forecast ----------
// Aspect limits match the shaded CalTopo layers: 45-degree sectors, neighbours joined.
function rules(problems) {
  const out = [];
  problems.forEach((p, n) => { for (const l of p.location) { const [d, b] = l.split(' '); out.push({ n, dir: DIRS.indexOf(d), lo: LOW[b], hi: HIGH[b] }); } });
  return out;
}

// ---------- grid helpers ----------
function makeGrid(box) { // box in UTM metres, snapped to 10 m
  const x0 = Math.floor(box[0] / 10) * 10, y0 = Math.floor(box[1] / 10) * 10, x1 = Math.ceil(box[2] / 10) * 10, y1 = Math.ceil(box[3] / 10) * 10;
  return { x0, y1, x1, y0, W: (x1 - x0) / C, H: (y1 - y0) / C };
}
function fillRings(g, rings, set) { // even-odd scanline fill at cell centres
  let lo = 1e12, hi = -1e12;
  for (const r of rings) for (let i = 1; i < r.length; i += 2) { lo = Math.min(lo, r[i]); hi = Math.max(hi, r[i]); }
  const a = Math.max(0, Math.floor((g.y1 - hi) / C)), b = Math.min(g.H - 1, Math.ceil((g.y1 - lo) / C));
  for (let i = a; i <= b; i++) {
    const y = g.y1 - (i + .5) * C, xs = [];
    for (const r of rings) for (let k = 0, m = r.length - 2; k < r.length; m = k, k += 2) {
      const y1 = r[k + 1], y2 = r[m + 1];
      if ((y1 > y) !== (y2 > y)) xs.push(r[k] + (y - y1) / (y2 - y1) * (r[m] - r[k]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const s = Math.max(0, Math.ceil((xs[k] - g.x0) / C - .5)), e = Math.min(g.W - 1, Math.floor((xs[k + 1] - g.x0) / C - .5));
      for (let j = s; j <= e; j++) set(i * g.W + j);
    }
  }
}
const undelta = r => { const o = new Array(r.length); let x = 0, y = 0; for (let i = 0; i < r.length; i += 2) { o[i] = x += r[i]; o[i + 1] = y += r[i + 1]; } return o; };
function blur(z, W, H) { // Gaussian, sigma = 1 cell
  const k = [1, .60653, .13534, .01111, .00034], s = k[0] + 2 * (k[1] + k[2] + k[3] + k[4]), t = new Float32Array(z.length), o = new Float32Array(z.length);
  const cl = (v, m) => v < 0 ? -v - 1 : v >= m ? 2 * m - v - 1 : v;
  for (let i = 0; i < H; i++) for (let j = 0; j < W; j++) { let v = 0; for (let d = -4; d <= 4; d++) v += k[Math.abs(d)] * z[i * W + (j < 4 || j >= W - 4 ? cl(j + d, W) : j + d)]; t[i * W + j] = v / s; }
  for (let i = 0; i < H; i++) for (let j = 0; j < W; j++) { let v = 0; for (let d = -4; d <= 4; d++) v += k[Math.abs(d)] * t[(i < 4 || i >= H - 4 ? cl(i + d, H) : i + d) * W + j]; o[i * W + j] = v / s; }
  return o;
}
class Heap { // smallest key first
  constructor(n = 1 << 16) { this.k = new Float32Array(n); this.v = new Int32Array(n); this.n = 0; }
  push(key, val) {
    if (this.n === this.k.length) { const k = new Float32Array(this.n * 2), v = new Int32Array(this.n * 2); k.set(this.k); v.set(this.v); this.k = k; this.v = v; }
    const { k, v } = this; let i = this.n++;
    while (i) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() { // top is read from this.key and the return value
    const { k, v } = this, val = v[0]; this.key = k[0]; const n = --this.n;
    if (n) { const kk = k[n], vv = v[n]; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= kk) break; k[i] = k[c]; v[i] = v[c]; i = c; } k[i] = kk; v[i] = vv; }
    return val;
  }
}

// ---------- elevation: USGS lidar read straight from the public files ----------
// Browsers can hand back a short piece of a file from their cache. Skip that cache, and refuse any piece of the wrong length.
const client = url => ({ url, async request({ headers, signal } = {}) {
  const r = await fetch(url, { headers, signal, cache: 'no-store' }), d = await r.arrayBuffer(), h = Object.entries(headers || {}).find(([k]) => /^range$/i.test(k)), m = h && /^bytes=(\d+)-(\d+)$/.exec(h[1]), t = /\/(\d+)$/.exec(r.headers.get('content-range') || '');
  if (!r.ok || (m && (r.status !== 206 || d.byteLength !== Math.min(+m[2], t ? t[1] - 1 : Infinity) - m[1] + 1))) throw Error('short read');
  return { ok: true, status: r.status, getHeader: n => r.headers.get(n) || undefined, getData: async () => d };
} });
async function loadElevation(g, tiles, GeoTIFF, say, prev) {
  const { W, H } = g, z = new Float32Array(W * H).fill(NaN), corners = zone => [[g.x0, g.y0], [g.x1, g.y0], [g.x0, g.y1], [g.x1, g.y1]].map(p => zone === 10 ? p : toUTM(...toLL(...p), zone));
  const boxes = { 10: corners(10), 11: corners(11) };
  const use = tiles.filter(t => { const b = boxes[t.e - 26900]; return Math.min(...b.map(p => p[0])) < t.b[2] && Math.max(...b.map(p => p[0])) > t.b[0] && Math.min(...b.map(p => p[1])) < t.b[3] && Math.max(...b.map(p => p[1])) > t.b[1]; });
  let left = W * H, done = 0;
  if (prev) for (let i = 0; i < prev.g.H; i++) for (let j = 0; j < prev.g.W; j++) { const y = i + (g.y1 - prev.g.y1) / C, x = j + (prev.g.x0 - g.x0) / C; if (y >= 0 && x >= 0 && y < H && x < W) { z[y * W + x] = prev.z[i * prev.g.W + j]; left--; } }
  const sample = async (url, level, toSrc) => { // fills only the cells that are still empty
    let i0 = 1e9, i1 = -1, j0 = 1e9, j1 = -1;
    for (let i = 0; i < H; i++) for (let j = 0; j < W; j++) if (z[i * W + j] !== z[i * W + j]) { if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; }
    if (i1 < 0) return;
    const tif = await GeoTIFF.fromCustomClient(client(url)), full = await tif.getImage(0), [bx0, by0, bx1, by1] = full.getBoundingBox();
    const im = level ? await tif.getImage(level) : full, w = im.getWidth(), h = im.getHeight(), rx = (bx1 - bx0) / w, ry = (by1 - by0) / h;
    const at = (i, j) => toSrc(g.x0 + (j + .5) * C, g.y1 - (i + .5) * C);
    let p0 = 1e9, p1 = -1e9, q0 = 1e9, q1 = -1e9;
    for (const [i, j] of [[i0, j0], [i0, j1], [i1, j0], [i1, j1], [(i0 + i1) >> 1, j0], [(i0 + i1) >> 1, j1], [i0, (j0 + j1) >> 1], [i1, (j0 + j1) >> 1]]) { const [x, y] = at(i, j), c = (x - bx0) / rx, r = (by1 - y) / ry; p0 = Math.min(p0, c); p1 = Math.max(p1, c); q0 = Math.min(q0, r); q1 = Math.max(q1, r); }
    p0 = Math.max(0, Math.floor(p0) - 3); q0 = Math.max(0, Math.floor(q0) - 3); p1 = Math.min(w, Math.ceil(p1) + 3); q1 = Math.min(h, Math.ceil(q1) + 3);
    if (p1 - p0 < 2 || q1 - q0 < 2) return;
    const [d] = await im.readRasters({ window: [p0, q0, p1, q1] }), ww = p1 - p0, hh = q1 - q0;
    for (let i = i0; i <= i1; i++) {
      // the projection is smooth: exact every 8th cell, straight line between
      let A = null, B = null;
      for (let j = j0; j <= j1; j++) {
        const s = (j - j0) & 7; if (!s) { A = B || at(i, j); B = at(i, j + 8); }
        const n = i * W + j; if (z[n] === z[n]) continue;
        const x = A[0] + (B[0] - A[0]) * s / 8, y = A[1] + (B[1] - A[1]) * s / 8, c = (x - bx0) / rx - .5 - p0, r = (by1 - y) / ry - .5 - q0;
        if (c < 0 || r < 0 || c > ww - 1 || r > hh - 1) continue;
        const c0 = Math.min(c | 0, ww - 2), r0 = Math.min(r | 0, hh - 2), u = c - c0, v = r - r0, m = r0 * ww + c0, a = d[m], b = d[m + 1], e = d[m + ww], f = d[m + ww + 1];
        if (!(a > -100 && b > -100 && e > -100 && f > -100)) continue;
        z[n] = (a * (1 - u) + b * u) * (1 - v) + (e * (1 - u) + f * u) * v; left--;
      }
    }
  };
  const steady = async (...a) => { // a dropped connection can cut a file short: start that file again
    for (let k = 1; ; k++) try { return await sample(...a); } catch (e) { if (k === 4) throw e; await new Promise(r => setTimeout(r, 400 * k)); }
  };
  for (const t of use) {
    say(`Loading elevation data, part ${++done} of ${use.length}`);
    if (!left) break;
    const zone = t.e - 26900; // tile may not touch any empty cell: skip it
    let any = false; for (let i = 0; i < H && !any; i += 4) for (let j = 0; j < W; j += 4) if (z[i * W + j] !== z[i * W + j]) { const p = [g.x0 + (j + .5) * C, g.y1 - (i + .5) * C], [x, y] = zone === 10 ? p : toUTM(...toLL(...p), zone); if (x > t.b[0] && x < t.b[2] && y > t.b[1] && y < t.b[3]) { any = true; break; } }
    if (!any) continue;
    await steady(S3 + '1m/Projects/' + t.u, 2, zone === 10 ? (x, y) => [x, y] : (x, y) => toUTM(...toLL(x, y), zone));
  }
  const coarse = left > 0 ? new Uint8Array(W * H) : null;
  if (left) { // gaps: the national 10 m elevation model
    for (let i = 0; i < z.length; i++) if (z[i] !== z[i]) coarse[i] = 1;
    say('Loading elevation data for the gaps');
    const c = boxes[10].map(p => toLL(...p)), names = new Set(c.map(([o, a]) => `n${Math.ceil(a)}w${Math.ceil(-o)}`));
    for (const n of names) if (left) await steady(`${S3}13/TIFF/current/${n}/USGS_13_${n}.tif`, 0, (x, y) => toLL(x, y));
    if (left) for (let i = 0; i < z.length; i++) if (z[i] !== z[i]) fail('Elevation data is missing for part of this area, so no line can be checked there.');
  }
  for (let i = 0; i < z.length; i++) if (!(z[i] > 300 && z[i] < 3500)) fail('The elevation data for this area looks wrong, so no line was drawn. Try again.');
  return { z, coarse };
}

// ---------- hazard ----------
function energy(z, W, H, seed) { // cells a slide could reach: energy line dropping at ALPHA, over open terrain
  const ta = Math.tan(ALPHA * R), S = C * ta, D = S * Math.SQRT2, E = new Float32Array(z.length).fill(-1e6), h = new Heap(1 << 18), out = new Uint8Array(z.length);
  for (let n = 0; n < z.length; n++) if (seed(n)) { E[n] = z[n]; h.push(-z[n], n); out[n] = 1; }
  while (h.n) {
    const n = h.pop(), e = -h.key; if (e < E[n]) continue;
    const i = n / W | 0, j = n - i * W;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      if (!di && !dj) continue; const y = i + di, x = j + dj; if (y < 0 || x < 0 || y >= H || x >= W) continue;
      const m = y * W + x, v = Math.fround(e - (di && dj ? D : S)); if (v > z[m] && v > E[m]) { E[m] = v; out[m] = 1; h.push(-v, m); }
    }
  }
  return out;
}
function hazard(g, z, rl, water, zoneRings, say) {
  const { W, H } = g, s = blur(z, W, H), flag = new Uint8Array(W * H), slope = new Float32Array(W * H), prob = new Uint8Array(W * H);
  for (let i = 0; i < H; i++) for (let j = 0; j < W; j++) {
    const n = i * W + j, l = j ? n - 1 : n, r = j < W - 1 ? n + 1 : n, u = i ? n - W : n, d = i < H - 1 ? n + W : n;
    const gx = (s[r] - s[l]) / ((r - l) * C), gy = (s[d] - s[u]) / ((d - u) / W * C), sl = slope[n] = Math.atan(Math.hypot(gx, gy)) / R;
    if (sl < STEEP) continue; flag[n] = F.STEEP; if (sl > STEEP_MAX) continue;
    const as = (Math.atan2(-gx, gy) / R + 360) % 360, ft = z[n] * FT;
    for (const k of rl) { let q = Math.abs(as - k.dir * 45); if (q > 180) q = 360 - q; if (q <= 23 && ft >= k.lo && ft <= k.hi) prob[n] |= 1 << k.n; }
    if (prob[n]) flag[n] |= F.PROBLEM;
  }
  say('Estimating how far slides could run');
  const ro = energy(z, W, H, n => flag[n] & F.PROBLEM), oh = energy(z, W, H, n => flag[n] & F.STEEP);
  const inside = new Uint8Array(W * H); fillRings(g, zoneRings, n => { inside[n] = 1; });
  for (let n = 0; n < flag.length; n++) { if (ro[n]) flag[n] |= F.RUNOUT; if (oh[n]) flag[n] |= F.OVERHEAD; if (!inside[n]) flag[n] |= F.OUTSIDE; }
  for (const [, rings] of water.lakes) { const q = rings.map(undelta); fillRings(g, q, n => { flag[n] |= F.WATER; }); }
  // streams: 1-based index of the stream in each 10 m cell
  const w = W / 2, hh = H / 2, stream = new Uint16Array(w * hh);
  water.streams.forEach(([, line], k) => {
    const p = undelta(line);
    for (let q = 2; q < p.length; q += 2) {
      const x = p[q - 2], y = p[q - 1], X = p[q], Y = p[q + 1]; if (Math.max(x, X) < g.x0 || Math.min(x, X) > g.x1 || Math.max(y, Y) < g.y0 || Math.min(y, Y) > g.y1) continue;
      const m = Math.ceil(Math.hypot(X - x, Y - y) / 5) || 1;
      for (let t = 0; t <= m; t++) { const c = Math.floor((x + (X - x) * t / m - g.x0) / 10), r = Math.floor((g.y1 - y - (Y - y) * t / m) / 10); if (c >= 0 && r >= 0 && c < w && r < hh) stream[r * w + c] = k + 1; }
    }
  });
  return { flag, slope, prob, stream };
}
function clearance(bad, W, H) { // distance in metres to the nearest avoided cell (chamfer, close enough for a preference)
  const d = new Float32Array(bad.length), S = C, D = C * Math.SQRT2; for (let n = 0; n < d.length; n++) d[n] = bad[n] ? 0 : 1e6;
  for (let i = 0; i < H; i++) for (let j = 0; j < W; j++) { const n = i * W + j; let v = d[n]; if (j) v = Math.min(v, d[n - 1] + S); if (i) { v = Math.min(v, d[n - W] + S); if (j) v = Math.min(v, d[n - W - 1] + D); if (j < W - 1) v = Math.min(v, d[n - W + 1] + D); } d[n] = v; }
  for (let i = H - 1; i >= 0; i--) for (let j = W - 1; j >= 0; j--) { const n = i * W + j; let v = d[n]; if (j < W - 1) v = Math.min(v, d[n + 1] + S); if (i < H - 1) { v = Math.min(v, d[n + W] + S); if (j < W - 1) v = Math.min(v, d[n + W + 1] + D); if (j) v = Math.min(v, d[n + W - 1] + D); } d[n] = v; }
  return d;
}

// ---------- route finding: A* over position, heading and climbing or descending ----------
const MV = [[-1, 0], [-2, 1], [-1, 1], [-1, 2], [0, 1], [1, 2], [1, 1], [2, 1], [1, 0], [2, -1], [1, -1], [1, -2], [0, -1], [-1, -2], [-1, -1], [-2, -1]];
const TRANSITION = 900, UP = 0, DOWN = 1;
function step(m, L, dz) { // cost of one move before the terrain preference, or -1 if it is too steep for climbing (m = UP) or descending
  const sl = Math.atan(dz / L) / R;
  if (m === UP) return sl > 14 || sl < -6 ? -1 : L + Math.max(dz, 0) * 6 + Math.max(0, sl - 8) ** 2 * L * .03 + Math.max(0, -dz) * 20;
  return sl > 1.5 || sl < -22 ? -1 : L / 2.5 + (sl > -3 ? L * .8 : 0) + Math.max(0, -sl - 14) ** 2 * L * .02;
}
// Cost still to go from every cell, climbing or descending, if turning were free. It never overstates, so the search stays exact but looks at far less ground.
function toGo(N, from, to) {
  const { z, blk, mul, wet, w, h } = N, E = new Float32Array(w * h * 2).fill(Infinity), hp = new Heap(1 << 18); let stop = Infinity, K = Infinity;
  const put = (s, d) => { d = Math.fround(d); if (d < E[s]) { E[s] = d; hp.push(d, s); } }; put(to * 2, 0); put(to * 2 + 1, 0);
  while (hp.n) {
    const s = hp.pop(), d = E[s]; if (hp.key > d) continue; if (d > stop) { K = d; break; }
    const x = s >> 1, m = s & 1, a = x / w | 0, b = x - a * w; if (x === from && stop === Infinity) stop = d * 1.15 + 2 * TRANSITION;
    put(s ^ 1, d + TRANSITION);
    for (let q = 0; q < 16; q++) { // step back to where this cell could be entered from
      const i = a - MV[q][0], j = b - MV[q][1]; if (i < 0 || j < 0 || i >= h || j >= w) continue; const n = i * w + j; if (blk[n] && n !== from) continue;
      if (q & 1 && (blk[((i + a) >> 1) * w + ((j + b) >> 1)] || blk[((i + a + 1) >> 1) * w + ((j + b + 1) >> 1)])) continue;
      const L = q & 1 ? 22.3607 : q & 2 ? 14.1421 : 10, c = step(m, L, z[x] - z[n]), u = mul[x]; if (c >= 0) put(n * 2 + m, d + c * u + L * (u - 1) * 2 + (wet[x] && !wet[n] ? 60 : 0));
    }
  }
  if (K < Infinity) for (let i = 0; i < E.length; i++) if (E[i] > K) E[i] = K;
  return E;
}
function solve(N, from, to, start) { // start: null, or {mode, head} carried over from the previous leg
  const { z, blk, mul, wet, w, h } = N, D = new Float32Array(w * h * 32).fill(Infinity), P = new Uint8Array(w * h * 32).fill(255), hp = new Heap(1 << 18);
  const E = toGo(N, from, to), est = s => E[(s >> 5) * 2 + (s & 1)] * .9995;
  const put = (s, d, p) => { d = Math.fround(d); if (d < D[s]) { D[s] = d; P[s] = p; const e = est(s); if (e < Infinity) hp.push(d + e, s); } };
  for (let k = 0; k < 16; k++) for (let m = 0; m < 2; m++) {
    let c = m ? TRANSITION : 0; if (start) { let t = Math.abs(k - start.head); t = Math.min(t, 16 - t); c = (m === start.mode ? 0 : TRANSITION) + t * t; }
    put(from * 32 + k * 2 + m, c, 254);
  }
  while (hp.n) {
    const s = hp.pop(), n = s >> 5, d = D[s]; if (hp.key > d + est(s) + .5) continue;
    const m = s & 1, k = (s >> 1) & 15;
    if (n === to) { // walk back
      const path = []; let q = s;
      for (;;) { path.push(q); const p = P[q]; if (p === 254) break; if (p === 200) { q ^= 1; continue; } const mv = MV[(q >> 1) & 15]; q = ((q >> 5) - mv[0] * w - mv[1]) * 32 + p * 2 + (q & 1); }
      return path.reverse();
    }
    put(s ^ 1, d + TRANSITION, 200);
    const i = n / w | 0, j = n - i * w;
    for (let q = 0; q < 16; q++) {
      let t = Math.abs(q - k); if (t > 8) t = 16 - t; if (t > 5 && m === DOWN) continue;
      const a = i + MV[q][0], b = j + MV[q][1]; if (a < 0 || b < 0 || a >= h || b >= w) continue;
      const x = a * w + b; if (blk[x]) continue;
      if (q & 1 && (blk[((i + a) >> 1) * w + ((j + b) >> 1)] || blk[((i + a + 1) >> 1) * w + ((j + b + 1) >> 1)])) continue;
      const L = q & 1 ? 22.3607 : q & 2 ? 14.1421 : 10, c = step(m, L, z[x] - z[n]); if (c < 0) continue;
      const u = mul[x]; put(x * 32 + q * 2 + m, d + c * u + L * (u - 1) * 2 + 1.2 * t * t + (wet[x] && !wet[n] ? 60 : 0), k);
    }
  }
  return null;
}

function reach(blk, w, h, a, b = -1) { // all open ground that can be reached from a, stopping early at b
  const seen = new Uint8Array(w * h), st = [a]; seen[a] = 1;
  while (st.length) { const n = st.pop(); if (n === b) break; const i = n / w | 0, j = n - i * w; for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const y = i + di, x = j + dj, m = y * w + x; if (y >= 0 && x >= 0 && y < h && x < w && !seen[m] && !blk[m]) { seen[m] = 1; st.push(m); } } }
  return seen;
}
const connected = (blk, w, h, a, b) => !!reach(blk, w, h, a, b)[b]; // quick test before the full search

function leastBlocked(blk, w, h, a, b) { // where does avoided terrain cut the way? Used only to point at it, never drawn as a line
  const D = new Float32Array(w * h).fill(Infinity), P = new Int32Array(w * h).fill(-1), hp = new Heap(); D[a] = 0; hp.push(0, a);
  while (hp.n) { const n = hp.pop(); if (hp.key > D[n]) continue; if (n === b) break; const i = n / w | 0, j = n - i * w;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const y = i + di, x = j + dj, m = y * w + x; if (y < 0 || x < 0 || y >= h || x >= w) continue; const d = Math.fround(D[n] + (di && dj ? 1.4142 : 1) * (blk[m] ? 40 : 1)); if (d < D[m]) { D[m] = d; P[m] = n; hp.push(d, m); } } }
  const o = []; for (let n = b; n >= 0; n = P[n]) o.push(n); return o.reverse();
}

// ---------- line clean-up and checks ----------
function simplify(p, tol) { const keep = new Uint8Array(p.length); keep[0] = keep[p.length - 1] = 1; const st = [[0, p.length - 1]];
  while (st.length) { const [a, b] = st.pop(), [x, y] = p[a], X = p[b][0] - x, Y = p[b][1] - y, L = X * X + Y * Y; let best = tol, at = -1;
    for (let i = a + 1; i < b; i++) { const u = p[i][0] - x, v = p[i][1] - y, t = L ? Math.max(0, Math.min(1, (u * X + v * Y) / L)) : 0, d = Math.hypot(u - t * X, v - t * Y); if (d > best) { best = d; at = i; } }
    if (at > 0) { keep[at] = 1; st.push([a, at], [at, b]); } }
  return p.filter((_, i) => keep[i]); }
function smooth(p, tol) { const q = simplify(p, tol), o = [q[0]]; for (let i = 1; i < q.length; i++) { const a = q[i - 1], b = q[i], t = Math.min(.25, 8 / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1)); if (i > 1) o.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); if (i < q.length - 1) o.push([b[0] - (b[0] - a[0]) * t, b[1] - (b[1] - a[1]) * t]); } o.push(q[q.length - 1]); return o; }
function dense(p, step) { const o = []; for (let i = 1; i < p.length; i++) { const [a, b] = p[i - 1], [c, d] = p[i], L = Math.hypot(c - a, d - b), m = Math.max(1, Math.ceil(L / step)); for (let t = 0; t < m; t++) o.push([a + (c - a) * t / m, b + (d - b) * t / m, L / m]); } o.push([...p[p.length - 1], 0]); return o; }

// Outlines of part of the hazard grid near the line, for maps that can only take shapes. 10 m cells; a cell counts if any part of it does.
const NEAR = 1600;
function outlines(g, line, test) {
  const w = g.W / 2, h = g.H / 2, near = new Float32Array(w * h).fill(1e6), on = new Uint8Array(w * h);
  for (const [x, y] of line) near[Math.min(h - 1, Math.max(0, Math.floor((g.y1 - y) / 10))) * w + Math.min(w - 1, Math.max(0, Math.floor((x - g.x0) / 10)))] = 0;
  const D = 10 * Math.SQRT2; // two sweeps give the distance to the line
  for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) { const n = i * w + j; let v = near[n]; if (j) v = Math.min(v, near[n - 1] + 10); if (i) { v = Math.min(v, near[n - w] + 10); if (j) v = Math.min(v, near[n - w - 1] + D); if (j < w - 1) v = Math.min(v, near[n - w + 1] + D); } near[n] = v; }
  for (let i = h - 1; i >= 0; i--) for (let j = w - 1; j >= 0; j--) { const n = i * w + j; let v = near[n]; if (j < w - 1) v = Math.min(v, near[n + 1] + 10); if (i < h - 1) { v = Math.min(v, near[n + w] + 10); if (j < w - 1) v = Math.min(v, near[n + w + 1] + D); if (j) v = Math.min(v, near[n + w - 1] + D); } near[n] = v; }
  for (let i = 1; i < h - 1; i++) for (let j = 1; j < w - 1; j++) { const n = i * w + j, a = 2 * i * g.W + 2 * j; if (near[n] <= NEAR && (test(g.flag[a]) || test(g.flag[a + 1]) || test(g.flag[a + g.W]) || test(g.flag[a + g.W + 1]))) on[n] = 1; }
  for (const [v, min] of [[0, 30], [1, 15]]) { // fill small holes first, then drop specks
    const seen = new Uint8Array(w * h);
    for (let s = w + 1; s < w * h; s++) if (on[s] === v && !seen[s]) { const st = [s], all = []; let edge = false; seen[s] = 1; while (st.length) { const n = st.pop(), j = n % w; if (all.length <= min) all.push(n); if (n < w || n >= w * (h - 1) || !j || j === w - 1) { edge = true; continue; } for (const m of [n - 1, n + 1, n - w, n + w]) if (!seen[m] && on[m] === v) { seen[m] = 1; st.push(m); } } if (all.length <= min && !edge) for (const n of all) on[n] = 1 - v; }
  }
  // walk the edges with the shaded side on the right, so outer rings and holes turn opposite ways
  const W1 = w + 1, next = new Map(), add = (a, b) => { const l = next.get(a); if (l) l.push(b); else next.set(a, [b]); };
  for (let i = 1; i < h - 1; i++) for (let j = 1; j < w - 1; j++) { const n = i * w + j, c = i * W1 + j; if (!on[n]) continue; if (!on[n - w]) add(c, c + 1); if (!on[n + 1]) add(c + 1, c + 1 + W1); if (!on[n + w]) add(c + 1 + W1, c + W1); if (!on[n - 1]) add(c + W1, c); }
  const rings = [];
  for (const [start, l] of next) while (l.length) {
    const r = [start]; let a = start, b = l.pop();
    while (b !== start) { r.push(b); const o = next.get(b); let k = 0; if (o.length > 1) { const d = b - a, right = d === 1 ? W1 : d === W1 ? -1 : d === -1 ? -W1 : 1; k = Math.max(0, o.indexOf(b + right)); } a = b; b = o.splice(k, 1)[0]; }
    const p = r.map(n => [g.x0 + n % W1 * 10, g.y1 - (n / W1 | 0) * 10]), m = p.length >> 1, q = [...simplify(p.slice(0, m + 1), 12), ...simplify([...p.slice(m), p[0]], 12).slice(1)];
    if (q.length > 3) rings.push(q.map(([x, y]) => toLL(x, y).map(v => +v.toFixed(4))));
  }
  return rings;
}

const inRings = (rings, x, y) => { let c = false; for (const r of rings) for (let k = 0, m = r.length - 2; k < r.length; m = k, k += 2) if ((r[k + 1] > y) !== (r[m + 1] > y) && x < r[k] + (y - r[k + 1]) / (r[m + 1] - r[k + 1]) * (r[m] - r[k])) c = !c; return c; };

/* plan({points:[{name,lon,lat}...], problems:[{name,location:[...]}]}, {tiles, water, zone}, GeoTIFF, say)
   Returns {ok:true, line, stats...} or {ok:false, reason, blocks}. Never forces a line through avoided terrain. */
async function plan(q, data, GeoTIFF, say = () => {}, dem = null) {
  const zr = data.zone.map(r => r.flatMap(([o, a]) => toUTM(o, a))), pts = q.points.map(p => ({ ...p, xy: toUTM(p.lon, p.lat) }));
  if (pts.length < 2) fail('Set a start and an end first.');
  for (const p of pts) if (!inRings(zr, ...p.xy)) {
    let d = 1e12; for (const r of zr) for (let i = 2; i < r.length; i += 2) { const X = r[i] - r[i - 2], Y = r[i + 1] - r[i - 1], u = p.xy[0] - r[i - 2], v = p.xy[1] - r[i - 1], t = Math.max(0, Math.min(1, (u * X + v * Y) / (X * X + Y * Y || 1))); d = Math.min(d, Math.hypot(u - t * X, v - t * Y)); }
    const ft = d * FT; fail(`“${p.name}” is about ${ft < 5000 ? Math.max(100, Math.round(ft / 100) * 100).toLocaleString('en-US') + ' ft' : (ft / 5280).toFixed(1) + ' miles'} outside the Sierra Avalanche Center forecast area, so there is no forecast to check that part against. Move it inside the dashed line on the map, or remove it.`, { name: p.name, lon: p.lon, lat: p.lat });
  }
  for (let i = 1; i < pts.length; i++) if (Math.hypot(pts[i].xy[0] - pts[i - 1].xy[0], pts[i].xy[1] - pts[i - 1].xy[1]) < 30) fail(`${pts[i - 1].name} and ${pts[i].name} are in the same place.`);
  const xs = pts.map(p => p.xy[0]), ys = pts.map(p => p.xy[1]), size = m => (Math.max(...xs) - Math.min(...xs) + 2 * m) * (Math.max(...ys) - Math.min(...ys) + 2 * m) / 1e6;
  if (size(1500) > MAX_KM2) fail('These points are too far apart for one line. Keep the whole tour within about 8 miles by 8 miles, or plan it in parts.');
  let res = null, seen = null;
  for (const m of [2000, 4000]) {
    if (m > 2000 && size(m) > MAX_KM2) break;
    const mm = size(m) > MAX_KM2 ? 1500 : m;
    if (m > 2000) say('No clean line yet. Looking farther out');
    res = await attempt(q, pts, [Math.min(...xs) - mm, Math.min(...ys) - mm, Math.max(...xs) + mm, Math.max(...ys) + mm], data, zr, say, dem || (async g => { const e = await loadElevation(g, data.tiles, GeoTIFF, say, seen); seen = { g, z: e.z }; return e; }));
    if (res.ok || res.final) break;
  }
  return res;
}
async function attempt(q, pts, box, data, zr, say, dem) {
  const g = makeGrid(box), { W, H } = g, w = W / 2, h = H / 2, { z, coarse } = await dem(g);
  say('Marking avalanche terrain');
  const hz = hazard(g, z, rules(q.problems), data.water, zr, say), { flag, slope, prob, stream } = hz, avoid = F.STEEP | F.PROBLEM | F.RUNOUT;
  const bad = new Uint8Array(W * H); for (let n = 0; n < bad.length; n++) bad[n] = flag[n] & avoid ? 1 : 0;
  const clear = clearance(bad, W, H), sm = blur(z, W, H);
  const N = { w, h, z: new Float32Array(w * h), blk: new Uint8Array(w * h), mul: new Float32Array(w * h), wet: stream }, why = new Uint8Array(w * h);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const n = r * w + c, a = 2 * r * W + 2 * c, four = [a, a + 1, a + W, a + W + 1]; let e = 0, cl = 0, sl = 0, oh = 0, f = 0;
    for (const k of four) { e += sm[k]; cl += clear[k]; sl += slope[k]; oh += flag[k] & F.OVERHEAD ? 1 : 0; f |= flag[k]; }
    N.z[n] = e / 4; why[n] = f; N.blk[n] = f & (avoid | F.WATER | F.OUTSIDE) ? 1 : 0;
    N.mul[n] = 1 + 2.5 * oh / 4 + 1.5 * Math.max(0, 1 - cl / 120) + 1.5 * Math.max(0, Math.min(1, (sl / 4 - 24) / 6));
  }
  const grid = { ...g, flag, prob }, notes = [], node = [], stuck = [];
  // open the shoreline around each point, then check that each point is on ground the line may use
  for (const p of pts) {
    const r = Math.floor((g.y1 - p.xy[1]) / 10), c = Math.floor((p.xy[0] - g.x0) / 10);
    for (let i = r - 2; i <= r + 2; i++) for (let j = c - 2; j <= c + 2; j++) if (i >= 0 && j >= 0 && i < h && j < w && !(why[i * w + j] & (avoid | F.OUTSIDE))) N.blk[i * w + j] = 0;
    let best = -1, bd = 45; for (let i = r - 4; i <= r + 4; i++) for (let j = c - 4; j <= c + 4; j++) if (i >= 0 && j >= 0 && i < h && j < w && !N.blk[i * w + j]) { const d = i === r && j === c ? 0 : Math.hypot(g.x0 + j * 10 + 5 - p.xy[0], g.y1 - i * 10 - 5 - p.xy[1]); if (d < bd) { bd = d; best = i * w + j; } }
    const at = why[r * w + c];
    if (best < 0) { stuck.push({ p, r, c, why: at & F.PROBLEM ? 'on one of today’s problem slopes' : at & F.STEEP ? 'on a slope over 30°' : at & F.RUNOUT ? 'in the estimated runout below one of today’s problem slopes' : at & F.WATER ? 'out on a lake' : 'on ground the line can’t use', kind: at & F.PROBLEM ? 'problem' : at & F.RUNOUT ? 'runout' : at & F.STEEP ? 'steep' : at & F.WATER ? 'water' : 'steep' }); node.push(-1); continue; }
    if (bd > 0) { notes.push(`${p.name} sits on or right next to avoided terrain, so the line stops about ${Math.round(bd * FT / 10) * 10} ft from it.`); p.xy = [g.x0 + (best % w) * 10 + 5, g.y1 - (best / w | 0) * 10 - 5]; }
    if (at & F.WATER) notes.push(`${p.name} is at the edge of a lake. Ice was not checked.`);
    node.push(best);
  }
  if (stuck.length) { // name every such point at once, with the nearest open ground that the other points can reach
    const from = node.find(n => n >= 0), open = from === undefined ? null : reach(N.blk, w, h, from), moves = [];
    for (const { p, r, c } of stuck) { let b = -1, bd = 80; for (let i = Math.max(0, r - 80); open && i <= Math.min(h - 1, r + 80); i++) for (let j = Math.max(0, c - 80); j <= Math.min(w - 1, c + 80); j++) { const n = i * w + j, d = Math.hypot(i - r, j - c); if (d < bd && open[n] && clear[2 * i * W + 2 * j] >= 20) { bd = d; b = n; } }
      if (b >= 0) { const i = b / w | 0, j = b - i * w, [lon, lat] = toLL(g.x0 + j * 10 + 5, g.y1 - i * 10 - 5); moves.push({ name: p.name, lon, lat, ft: Math.max(10, Math.round(bd * 10 * FT / 10) * 10), dir: DIRS[Math.round((Math.atan2(j - c, r - i) / R + 360) / 45) % 8] }); } }
    return { ok: false, final: true, grid, reason: stuck.map(({ p, why }) => `“${p.name}” is ${why}.`).join(' '), moves, blocks: stuck.map(({ p, kind }) => ({ lon: p.lon, lat: p.lat, kind })) };
  }
  let carry = null; const states = [], legEnd = [];
  for (let k = 1; k < node.length; k++) {
    say(node.length > 2 ? `Finding the line, leg ${k} of ${node.length - 1}` : 'Finding the line');
    const path = connected(N.blk, w, h, node[k - 1], node[k]) ? solve(N, node[k - 1], node[k], carry, false) : null;
    if (!path) { // say what is in the way, without offering a line through it
      const blocks = []; let last = -99;
      leastBlocked(N.blk, w, h, node[k - 1], node[k]).forEach((n, i) => { if (!N.blk[n]) return; if (i - last > 12) blocks.push({ n: [], f: 0 }); last = i; const b = blocks[blocks.length - 1]; b.n.push(n); b.f |= why[n]; });
      return { ok: false, grid, reason: `There is no clean line from ${pts[k - 1].name} to ${pts[k].name} today.`, detail: blocks.length ? '' : 'The ground between them is too steep to climb or ski at a steady grade, even where it is not avalanche terrain.',
        blocks: blocks.map(b => { const n = b.n[b.n.length >> 1], [lon, lat] = toLL(g.x0 + (n % w) * 10 + 5, g.y1 - (n / w | 0) * 10 - 5); return { lon, lat, kind: b.f & F.PROBLEM ? 'problem' : b.f & F.RUNOUT ? 'runout' : b.f & F.STEEP ? 'steep' : b.f & F.WATER ? 'water' : 'outside' }; }) };
    }
    const e = path[path.length - 1]; carry = { mode: e & 1, head: (e >> 1) & 15 };
    for (const s of path) states.push(s); legEnd.push(states.length - 1);
  }
  say('Checking the line');
  // split into climbing and descending runs, clean each run, keep the via points exact
  const xy = n => [g.x0 + (n % w) * 10 + 5, g.y1 - (n / w | 0) * 10 - 5], runs = []; let run = null;
  states.forEach((s, i) => { const m = s & 1, p = xy(s >> 5); const via = legEnd.indexOf(i); if (!run || run.mode !== m) { const prev = run && run.p[run.p.length - 1]; if (run && run.p.length < 2) runs.pop(); run = { mode: m, p: prev ? [prev] : [], cut: [] }; runs.push(run); } const l = run.p[run.p.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) run.p.push(p); if (via >= 0 && via < legEnd.length - 1) run.cut.push(run.p.length - 1); });
  const good = runs.filter(r => r.p.length > 1); good[0].p[0] = pts[0].xy; const lr = good[good.length - 1]; lr.p[lr.p.length - 1] = pts[pts.length - 1].xy;
  const cell = ([x, y]) => Math.min(H - 1, Math.max(0, Math.floor((g.y1 - y) / C))) * W + Math.min(W - 1, Math.max(0, Math.floor((x - g.x0) / C)));
  const hits = p => dense(p, 2).filter(c => bad[cell(c)]).length;
  for (const r of good) {
    const ends = [0, ...r.cut.filter(c => c > 0 && c < r.p.length - 1), r.p.length - 1], out = [];
    for (let i = 1; i < ends.length; i++) { const part = r.p.slice(ends[i - 1], ends[i] + 1); if (part.length < 2) continue; let s = part; for (const tol of [5, 3, 1]) { const c = smooth(part, tol); if (!hits(c)) { s = c; break; } } if (hits(s)) return { ok: false, final: true, grid, reason: 'The line found did not pass the final check against avoided terrain, so it is not shown.', blocks: [] }; out.push(...(out.length ? s.slice(1) : s)); }
    r.p = out;
  }
  const elev = ([x, y]) => { const c = Math.min(W - 1.001, Math.max(0, (x - g.x0) / C - .5)), r = Math.min(H - 1.001, Math.max(0, (g.y1 - y) / C - .5)), a = c | 0, b = r | 0, u = c - a, v = r - b, n = b * W + a; return (sm[n] * (1 - u) + sm[n + 1] * u) * (1 - v) + (sm[n + W] * (1 - u) + sm[n + W + 1] * u) * v; };
  const profile = [], over = [], changes = [], crossed = []; let dist = 0, up = 0, down = 0, maxSlope = 0, near = 1e9, coarseM = 0, lastS = 0, hi = null, prevE = null;
  good.forEach((r, ri) => {
    if (ri) { const p = r.p[0]; changes.push({ to: r.mode ? 'down' : 'up', ll: toLL(...p), ft: elev(p) * FT, m: dist }); }
    for (const p of dense(r.p, 5)) {
      const n = cell(p), e = elev(p) * FT; maxSlope = Math.max(maxSlope, slope[n]); near = Math.min(near, clear[n]); if (coarse && coarse[n]) coarseM += p[2];
      if (prevE === null) prevE = e; else if (Math.abs(e - prevE) > 6) { if (e > prevE) up += e - prevE; else down += prevE - e; prevE = e; }
      if (!hi || e > hi.ft) hi = { ft: e, ll: toLL(p[0], p[1]) };
      profile.push([dist, e, r.mode]);
      if (flag[n] & F.OVERHEAD) { const o = over[over.length - 1]; if (o && dist - o.to < 60) { o.to = dist; o.len += p[2]; o.pts.push(p); o.lo = Math.min(o.lo, e); o.hi = Math.max(o.hi, e); } else over.push({ from: dist, to: dist, len: p[2], pts: [p], lo: e, hi: e }); }
      const s = stream[Math.min(h - 1, Math.floor((g.y1 - p[1]) / 10)) * w + Math.min(w - 1, Math.floor((p[0] - g.x0) / 10))]; if (s && s !== lastS) { const nm = data.water.streams[s - 1][0]; if (!crossed.some(c => c.s === s && dist - c.m < 100)) crossed.push({ s, name: nm, m: dist, ll: toLL(p[0], p[1]) }); } lastS = s;
      dist += p[2];
    }
  });
  const walk = good.flatMap(r => dense(r.p, 10)), shapes = { runout: outlines(grid, walk, f => f & F.RUNOUT), below: outlines(grid, walk, f => f & F.OVERHEAD && !(f & F.RUNOUT)) };
  return { ok: true, grid, notes, box, shapes,
    runs: good.map(r => ({ mode: r.mode ? 'down' : 'up', line: r.p.map(p => toLL(...p).map(v => +v.toFixed(6))) })),
    stats: { miles: dist / 1609.344, up, down, high: hi, maxSlope, nearFt: near * FT, coarseFt: coarseM * FT, transitions: changes,
      overhead: over.map(o => ({ ft: o.len * FT, lo: o.lo, hi: o.hi, ll: toLL(o.pts[o.pts.length >> 1][0], o.pts[o.pts.length >> 1][1]), from: o.from, to: o.to })), streams: crossed.map(({ name, ll }) => ({ name, ll })) },
    profile: profile.filter((_, i) => i % Math.ceil(profile.length / 600) === 0 || i === profile.length - 1) };
}
G.Tour = { plan, toUTM, toLL, FLAGS: F, C, ALPHA, STEEP, LOW, HIGH, inRings, _: { hazard, makeGrid, energy, blur, clearance, solve, Heap, loadElevation, rules } };
})(typeof self !== 'undefined' ? self : globalThis);
