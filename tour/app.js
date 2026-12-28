'use strict';
(() => {
const $ = i => document.getElementById(i), esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`), nf = n => Math.round(n).toLocaleString('en-US'), r10 = n => nf(Math.round(n / 10) * 10);
const DIRS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'], BANDS = ['lower', 'middle', 'upper'], DN = ['Not rated', 'Low', 'Moderate', 'Considerable', 'High', 'Extreme'];
const COLORS = ['A200FF', 'FF3D00', '00A89D', '0066FF', '8B4513'], CN = ['purple', 'orange', 'teal', 'blue', 'brown'], { LOW, HIGH, FLAGS } = Tour;
const API = 'https://api.avalanche.org/v2/public/product?center_id=SAC&zone_id=2458&type=', LA = { timeZone: 'America/Los_Angeles' };
const time = z => new Date(z).toLocaleString('en-US', { ...LA, weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
let P = null, why = '', pts = { Start: null, mids: [], End: null }, adding = false, job = 0, last = null, worker = null;

// ---------- map ----------
const map = L.map('map', { zoomSnap: .5 }).setView([39.0, -120.12], 10);
map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
const usgs = (n, o) => L.tileLayer(`https://basemap.nationalmap.gov/arcgis/rest/services/${n}/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 16, maxZoom: 18, attribution: 'U.S. Geological Survey', ...o });
const topo = usgs('USGSTopo').addTo(map);
L.control.layers({ 'Topo map': topo, 'Satellite': usgs('USGSImageryTopo') }, null, { position: 'topright' }).addTo(map); L.control.scale().addTo(map);
fetch('/tour/data.json').then(r => r.json()).then(d => L.polygon(d.zone.map(r => r.map(([o, a]) => [a, o])), { color: '#241a36', weight: 2, dashArray: '6 5', fill: false, interactive: false }).addTo(map)).catch(() => {});
const drawn = L.layerGroup().addTo(map); let shade = null;
const hex = h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
const Shade = L.GridLayer.extend({ // colours each screen pixel from the 5 m hazard grid
  createTile(c) {
    const cv = document.createElement('canvas'), g = this.options.grid, S = this.getTileSize().x; cv.width = cv.height = S;
    const x = cv.getContext('2d'), im = x.createImageData(S, S), at = (i, j) => { const p = map.unproject([c.x * S + j, c.y * S + i], c.z); return Tour.toUTM(p.lng, p.lat); };
    const N = 8, K = S / N, grid = []; for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) grid.push(at(i * K, j * K));
    for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) {
      const a = i / K | 0, b = j / K | 0, v = i / K - a, u = j / K - b, m = a * (N + 1) + b, p = grid[m], q = grid[m + 1], r = grid[m + N + 1], s = grid[m + N + 2], mix = k => (p[k] * (1 - u) + q[k] * u) * (1 - v) + (r[k] * (1 - u) + s[k] * u) * v;
      const col = Math.floor((mix(0) - g.x0) / Tour.C), row = Math.floor((g.y1 - mix(1)) / Tour.C); if (col < 0 || row < 0 || col >= g.W || row >= g.H) continue;
      const n = row * g.W + col, f = g.flag[n]; let rgb = null, al = 0;
      if (f & FLAGS.PROBLEM) { const on = []; for (let k = 0; k < 8; k++) if (g.prob[n] >> k & 1) on.push(hex(COLORS[k % 5])); rgb = [0, 1, 2].map(k => on.reduce((t, o) => t + o[k], 0) / on.length); al = 150; }
      else if (f & FLAGS.STEEP) { rgb = [90, 80, 100]; al = 150; } else if (f & FLAGS.RUNOUT) { rgb = [247, 148, 30]; al = 105; } else if (f & FLAGS.OVERHEAD) { rgb = [255, 225, 60]; al = 95; }
      if (rgb) { const o = (i * S + j) * 4; im.data[o] = rgb[0]; im.data[o + 1] = rgb[1]; im.data[o + 2] = rgb[2]; im.data[o + 3] = al; }
    }
    x.putImageData(im, 0, 0); return cv;
  }
});
const key = L.control({ position: 'bottomright' }); key.onAdd = () => { const d = L.DomUtil.create('div'); d.id = 'key'; d.hidden = true; return d; }; key.addTo(map);

// ---------- points ----------
const list = () => [...(pts.Start ? [{ name: 'Start', ...pts.Start }] : []), ...pts.mids.map((p, i) => ({ name: `Midpoint ${i + 1}`, ...p })), ...(pts.End ? [{ name: 'End', ...pts.End }] : [])];
const pins = L.layerGroup().addTo(map);
function setPoint(name, p) { if (name === 'Start' || name === 'End') pts[name] = p; else { const i = +name.split(' ')[1] - 1; if (p) pts.mids[i] = p; else pts.mids.splice(i, 1); } }
function render() {
  pins.clearLayers(); $('pts').innerHTML = '';
  for (const p of list()) {
    const cls = p.name.split(' ')[0], tx = cls === 'Midpoint' ? p.name.split(' ')[1] : cls[0];
    L.marker([p.lat, p.lon], { draggable: true, title: p.name, alt: p.name, icon: L.divIcon({ className: '', iconSize: [26, 26], html: `<div class="dot ${cls}">${tx}</div>` }) }).on('dragend', e => { const q = e.target.getLatLng(); setPoint(p.name, { lat: q.lat, lon: q.lng }); reset(); render(); }).addTo(pins);
    const li = document.createElement('li'); li.innerHTML = `<span class="dot ${cls}" aria-hidden="true">${tx}</span><span>${p.name}</span>${cls === 'Midpoint' && tx > 1 ? '<button class="up">Earlier</button>' : ''}<button class="rm" aria-label="Remove ${p.name}">Remove</button>`;
    li.querySelector('.rm').onclick = () => { setPoint(p.name, null); reset(); render(); };
    const up = li.querySelector('.up'); if (up) up.onclick = () => { const i = tx - 1;[pts.mids[i - 1], pts.mids[i]] = [pts.mids[i], pts.mids[i - 1]]; reset(); render(); };
    $('pts').append(li);
  }
  const both = pts.Start && pts.End; if (!both) adding = false;
  $('hint').textContent = !pts.Start ? 'Click the map where you want to start.' : !pts.End ? 'Now click where you want to end.' : adding ? 'Click the map to place the midpoint.' : 'Drag a point to move it.';
  $('mid').disabled = !both || pts.mids.length > 7; $('mid').setAttribute('aria-pressed', adding); $('loop').disabled = !pts.Start; $('clear').disabled = !pts.Start && !pts.End;
  $('go').disabled = !both || !current(); map.getContainer().style.cursor = both && !adding ? '' : 'crosshair';
}
function reset() { job++; if (worker && !$('busy').hidden) { worker.terminate(); worker = null; } $('busy').hidden = true; last = null; $('out').hidden = true; drawn.clearLayers(); if (shade) { shade.remove(); shade = null; } $('key').hidden = true; }
map.on('click', e => { const p = { lat: e.latlng.lat, lon: e.latlng.lng }; if (!pts.Start) pts.Start = p; else if (!pts.End) pts.End = p; else if (adding) { pts.mids.push(p); adding = false; } else return; reset(); render(); });
$('mid').onclick = () => { adding = !adding; render(); };
$('loop').onclick = () => { pts.End = { ...pts.Start, lat: pts.Start.lat + .00006 }; adding = !pts.mids.length; reset(); render(); };
$('clear').onclick = () => { pts = { Start: null, mids: [], End: null }; reset(); render(); };
$('file').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { take(read(await f.text())); } catch (x) { $('hint').textContent = x.plain || 'That file could not be read. Export GeoJSON, GPX or KML from CalTopo.'; } };
function read(t) { // named points from a CalTopo export
  const out = []; if (/^\s*\{/.test(t)) { const j = JSON.parse(t); for (const f of j.features || []) if (f.geometry?.type === 'Point') out.push([f.properties?.title ?? f.properties?.name ?? '', ...f.geometry.coordinates]); }
  else { const d = new DOMParser().parseFromString(t, 'text/xml'), all = n => [...d.getElementsByTagNameNS('*', n)], tx = (e, n) => e.getElementsByTagNameNS('*', n)[0]?.textContent.trim() || '';
    for (const w of all('wpt')) out.push([tx(w, 'name'), +w.getAttribute('lon'), +w.getAttribute('lat')]);
    for (const m of all('Placemark')) { const p = m.getElementsByTagNameNS('*', 'Point')[0]; if (p) out.push([tx(m, 'name'), ...tx(p, 'coordinates').split(',').map(Number)]); } }
  return out.map(([n, lon, lat]) => ({ n: String(n).trim(), lon: +lon, lat: +lat })).filter(p => isFinite(p.lat) && isFinite(p.lon));
}
function take(a) {
  const one = re => a.filter(p => re.test(p.n)), s = one(/^start$/i), e = one(/^(end|finish|destination)$/i), m = one(/^mid[\s-]?(point)?\s*\d*$/i).sort((x, y) => (+x.n.match(/\d+/) || 0) - (+y.n.match(/\d+/) || 0));
  const err = t => { throw { plain: t }; };
  if (!s.length || !e.length) err('That file needs one marker named Start and one named End.'); if (s.length > 1 || e.length > 1) err('That file has more than one Start or End. Keep one of each.'); if (m.length > 8) err('That is too many midpoints. Use 8 or fewer.');
  const c = p => ({ lat: p.lat, lon: p.lon }); pts = { Start: c(s[0]), mids: m.map(c), End: c(e[0]) }; reset(); render(); map.fitBounds(L.latLngBounds(list().map(p => [p.lat, p.lon])).pad(.4));
}

// ---------- forecast ----------
const current = () => P && new Date(P.expires_time) > new Date();
function check(f, w) {
  if (!f || !Array.isArray(f.forecast_avalanche_problems) || !(f.forecast_zone || []).some(z => +z.id === 2458)) throw Error('The forecast could not be read.');
  if (f.status !== 'published' || isNaN(Date.parse(f.published_time)) || isNaN(Date.parse(f.expires_time))) throw Error('Today’s forecast is not published yet.');
  const probs = [...f.forecast_avalanche_problems].sort((a, b) => a.rank - b.rank).map(p => { const loc = (p.location || []).map(String); if (!loc.length) throw Error(`${p.name} has no slope directions, so it cannot be mapped.`); for (const l of loc) { const [d, b, x] = l.split(' '); if (!DIRS.includes(d) || !BANDS.includes(b) || x) throw Error('The forecast uses a location this page does not know.'); } return { name: String(p.name), location: loc }; });
  if (probs.length > 8) throw Error('The forecast has more problems than this page can map.');
  const lv = v => { const d = (f.danger || []).find(x => x.valid_day === v) || {}; return Math.max(...BANDS.map(b => DN[+d[b]] ? +d[b] : 0)); };
  const warn = w?.published_time && new Date(w.expires_time) > new Date() ? { type: String(w.product_type || 'notice').replace(/[^a-z ]/gi, ''), until: w.expires_time } : null;
  return { published_time: f.published_time, expires_time: f.expires_time, probs, today: lv('current'), next: lv('tomorrow'), warn };
}
async function load() {
  const get = t => fetch(API + t).then(r => { if (!r.ok) throw Error(); return r.json(); }), old = P?.published_time;
  try { const [f, w] = await Promise.all([get('forecast'), get('warning').catch(() => null)]); try { P = check(f, w); why = ''; } catch (e) { P = null; why = e.message; } } catch { if (!P) why = 'The forecast could not be loaded. Check your connection and reload.'; }
  if (old && old !== P?.published_time) reset(); status();
}
function status() {
  const ok = current(), s = $('strip'); s.hidden = true; s.className = '';
  if (!ok) { $('when').textContent = ''; s.hidden = false; s.className = 'red'; s.textContent = why || 'The last forecast has expired, so no line can be drawn. New forecasts usually come out around 7 AM Pacific.'; if (last) reset(); }
  else { $('when').textContent = `Forecast issued ${time(P.published_time)}. Good until ${time(P.expires_time)}.`;
    const full = '<a href="https://www.sierraavalanchecenter.org/forecasts/avalanche/central-sierra-nevada" target="_blank" rel="noopener">Read the full forecast</a>', a = P.warn ? `Avalanche ${esc(P.warn.type)} until ${time(P.warn.until)}. ` : '', b = P.today >= 3 ? `Danger today is ${DN[P.today].toLowerCase()}. ` : '';
    if (a || b) { s.hidden = false; s.className = P.today > 3 || P.warn?.type === 'warning' ? 'red' : ''; s.innerHTML = a + b + full + '.'; } }
  render();
}

// ---------- drawing ----------
$('go').onclick = () => {
  if (!current()) return status(); reset(); const id = ++job, q = { id, points: list(), problems: P.probs };
  if (!worker) worker = new Worker('/tour/worker.js');
  $('busy').hidden = false; $('busy').firstChild.textContent = 'Starting'; $('go').disabled = true;
  const end = () => { $('busy').hidden = true; $('go').disabled = false; };
  worker.onerror = () => { end(); worker = null; show(`<div class="note red"><p>The line could not be worked out on this device. Reload the page and try again.</p></div>`); };
  worker.onmessage = ({ data: m }) => { if (m.id !== job) return; if (m.say) { $('busy').firstChild.textContent = m.say; return; } end(); if (m.error) { console.warn(m.detail); show(`<div class="note red"><p>${esc(m.error)}</p></div>`); } else result(m.result, q); };
  worker.postMessage(q);
};
const show = h => { $('out').innerHTML = h; $('out').hidden = false; $('out').focus({ preventScroll: true }); $('out').scrollIntoView({ block: 'nearest' }); };
const KIND = { problem: 'today’s problem slopes', runout: 'estimated runout below a problem slope', steep: 'a slope over 30°', water: 'a lake or river', outside: 'the edge of the forecast area' };
const spot = (ll, color, label) => L.circleMarker([ll[1], ll[0]], { radius: 9, color: '#1d1529', weight: 2, fillColor: color, fillOpacity: 1 }).bindTooltip(label).addTo(drawn);
const expiry = () => `Built from the forecast issued ${time(P.published_time)}. Don’t use it after ${time(P.expires_time)}.`;
function result(r, q) {
  if (r.grid) { shade = new Shade({ grid: r.grid, pane: 'overlayPane', maxZoom: 18 }).addTo(map); shade.getContainer().style.zIndex = 0;
    $('key').hidden = false; $('key').innerHTML = P.probs.map((p, i) => [`#${COLORS[i % 5]}`, p.name]).concat([['#f7941e', 'Runout from those, estimated'], ['#5a5064', 'Other slopes over 30°'], ['#ffe13c', 'Below other slopes over 30°']]).map(([c, t]) => `<div><i style="background:${c}"></i>${esc(t)}</div>`).join(''); }
  if (!r.ok) {
    (r.blocks || []).forEach(b => spot([b.lon, b.lat], '#ed1c24', 'In the way: ' + KIND[b.kind]));
    show(`<h2>No line drawn</h2><div class="note red"><p><b>${esc(r.reason)}</b></p>${r.detail ? `<p>${esc(r.detail)}</p>` : ''}${r.blocks?.length && !/Move it/.test(r.reason) ? `<p>In the way: ${[...new Set(r.blocks.map(b => KIND[b.kind]))].join(', ')}. The red dots on the map show where.</p>` : ''}</div><p>Try a midpoint that leads around it, or a different destination.</p>`);
    if (r.blocks?.length) map.fitBounds(L.latLngBounds([...q.points.map(p => [p.lat, p.lon]), ...r.blocks.map(b => [b.lat, b.lon])]).pad(.15)); return;
  }
  last = { r, q, P }; const s = r.stats, ll = l => l.map(([o, a]) => [a, o]);
  for (const x of r.runs) L.polyline(ll(x.line), { color: '#fff', weight: 8, opacity: .9, interactive: false }).addTo(drawn);
  for (const x of r.runs) L.polyline(ll(x.line), { color: '#0b57e3', weight: 4, dashArray: x.mode === 'down' ? '9 7' : null }).bindTooltip(x.mode === 'up' ? 'Climb' : 'Descent').addTo(drawn);
  s.overhead.forEach(o => spot(o.ll, '#ffc21a', `Below slopes over 30° for ${r10(o.ft)} ft`)); s.transitions.forEach(t => spot(t.ll, '#fff', t.to === 'down' ? 'Skins off' : 'Skins on'));
  map.fitBounds(L.latLngBounds(r.runs.flatMap(x => ll(x.line))).pad(.12));
  const weak = [...s.overhead.map((o, i) => `<li><button data-o="${i}">About ${r10(Math.max(10, o.ft))} ft of the line</button>, at ${r10(o.lo)}${o.hi - o.lo > 20 ? ` to ${r10(o.hi)}` : ''} ft, is below slopes over 30° that aren’t in today’s problem list.</li>`), `<li>Its closest pass to avoided terrain is about ${r10(Math.max(10, s.nearFt))} ft. The steepest mapped ground it crosses is ${Math.floor(s.maxSlope)}°.</li>`,
    ...(s.streams.length ? [`<li>It crosses ${s.streams.length === 1 ? 'a mapped stream' : s.streams.length + ' mapped streams'}${s.streams.some(x => x.name) ? `, including ${[...new Set(s.streams.map(x => x.name).filter(Boolean))].map(esc).join(', ')}` : ''}. Snow bridges were not checked.</li>`] : []), ...(s.coarseFt > 100 ? [`<li>About ${r10(s.coarseFt)} ft of it uses less detailed elevation data.</li>`] : []), ...r.notes.map(n => `<li>${esc(n)}</li>`)];
  show(`<h2>Draft line drawn</h2><div class="note${P.today > 3 ? ' red' : ''}"><p><b>This is a planning draft, not a safe route.</b> ${esc(expiry())}</p>${P.today > 3 ? `<p>Danger is ${DN[P.today].toLowerCase()} today. Staying off mapped slopes is not enough on a day like this.</p>` : ''}</div>
<dl><div><dt>Distance</dt><dd>${s.miles.toFixed(1)} <small>miles</small></dd></div><div><dt>High point</dt><dd>${r10(s.high.ft)} <small>ft</small></dd></div><div><dt>Climb</dt><dd>${r10(s.up)} <small>ft</small></dd></div><div><dt>Descent</dt><dd>${r10(s.down)} <small>ft</small></dd></div></dl>
<p><b>${s.transitions.length ? `${s.transitions.length} transition${s.transitions.length > 1 ? 's' : ''}` : 'No transitions'}</b>${s.transitions.length ? ': ' + s.transitions.map(t => `skins ${t.to === 'down' ? 'off' : 'on'} at ${r10(t.ft)} ft`).join(', ') : ''}.</p>
<div id="chart"></div><p class="soft" id="read">Solid line: climb. Dashed line: descent.${s.overhead.length ? ' Yellow: below other steep slopes.' : ''}</p>
<h3>Check these yourself</h3><ul class="weak">${weak.join('')}</ul>
<div class="row"><button id="ct">Download for CalTopo</button><button id="gpx">Download GPX</button></div><p class="soft">In CalTopo, open your map, choose Import and pick the file. It adds the line, your points and today’s problem layers.</p>`);
  document.querySelectorAll('[data-o]').forEach(b => { b.onclick = () => { const o = s.overhead[b.dataset.o]; map.setView([o.ll[1], o.ll[0]], 16); }; });
  $('ct').onclick = () => save(`tour-line-${day()}.json`, caltopo(), 'application/json'); $('gpx').onclick = () => save(`tour-line-${day()}.gpx`, gpx(), 'application/gpx+xml'); chart(r);
}
function chart(r) {
  const p = r.profile, W = 364, H = 150, l = 44, b = 20, t = 8, X = p[p.length - 1][0], lo = Math.floor(Math.min(...p.map(q => q[1])) / 100) * 100, hi = Math.ceil(Math.max(...p.map(q => q[1])) / 100) * 100, x = m => l + m / X * (W - l - 6), y = f => t + (1 - (f - lo) / (hi - lo || 1)) * (H - t - b);
  let paths = '', i = 0; while (i < p.length) { let j = i; while (j + 1 < p.length && p[j + 1][2] === p[i][2]) j++; const seg = p.slice(i, Math.min(j + 2, p.length)); paths += `<path d="M${seg.map(q => x(q[0]).toFixed(1) + ' ' + y(q[1]).toFixed(1)).join('L')}" fill="none" stroke="light-dark(#0b57e3,#7fb0ff)" stroke-width="2.5" ${p[i][2] ? 'stroke-dasharray="6 4"' : ''}/>`; i = j + 1; }
  $('chart').innerHTML = `<svg id="prof" viewBox="0 0 ${W} ${H}" role="img" aria-label="Elevation along the line, from ${nf(lo)} to ${nf(hi)} feet">${r.stats.overhead.map(o => `<rect x="${x(o.from)}" y="${t}" width="${Math.max(3, x(o.to) - x(o.from))}" height="${H - t - b}" fill="#ffc21a" opacity=".55"/>`).join('')}<path d="M${l} ${y(lo)}H${W - 6}M${l} ${y(hi)}H${W - 6}" stroke="var(--line)"/><text x="${l - 6}" y="${y(hi) + 8}" text-anchor="end">${nf(hi)}</text><text x="${l - 6}" y="${y(lo)}" text-anchor="end">${nf(lo)}</text><text x="${l}" y="${H - 4}">0</text><text x="${W - 6}" y="${H - 4}" text-anchor="end">${(X / 1609.344).toFixed(1)} miles</text>${paths}<path id="cur" stroke="var(--ink)" d=""/></svg>`;
  const flat = r.runs.flatMap(q => q.line), cum = [0]; for (let k = 1; k < flat.length; k++) cum.push(cum[k - 1] + map.distance([flat[k - 1][1], flat[k - 1][0]], [flat[k][1], flat[k][0]]));
  let dot = null; const txt = $('read').textContent, sv = $('prof');
  sv.onpointermove = e => { const bx = sv.getBoundingClientRect(), f = Math.max(0, Math.min(1, ((e.clientX - bx.left) * W / bx.width - l) / (W - l - 6))), q = p.reduce((a, c) => Math.abs(c[0] - f * X) < Math.abs(a[0] - f * X) ? c : a), d = f * cum[cum.length - 1]; let k = cum.findIndex(v => v >= d); k = Math.max(1, k); const u = (d - cum[k - 1]) / (cum[k] - cum[k - 1] || 1), at = [flat[k - 1][1] + (flat[k][1] - flat[k - 1][1]) * u, flat[k - 1][0] + (flat[k][0] - flat[k - 1][0]) * u];
    $('cur').setAttribute('d', `M${x(q[0])} ${t}V${H - b}`); $('read').textContent = `${(q[0] / 1609.344).toFixed(1)} miles in, ${nf(q[1])} ft, ${q[2] ? 'descent' : 'climb'}`; if (!dot) dot = L.circleMarker(at, { radius: 7, color: '#fff', weight: 3, fillColor: '#0b57e3', fillOpacity: 1, interactive: false }).addTo(drawn); else dot.setLatLng(at); };
  sv.onpointerleave = () => { $('cur').setAttribute('d', ''); $('read').textContent = txt; if (dot) { dot.remove(); dot = null; } };
}

// ---------- files ----------
const day = () => new Date(last.P.published_time).toLocaleDateString('en-CA', LA);
function save(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
const about = () => { const { r, P } = last, s = r.stats; return `Planning draft, not a safe route. Built from the Sierra Avalanche Center forecast issued ${time(P.published_time)}, which expires ${time(P.expires_time)}. Don't use it after that. Stays off mapped slopes over 30 degrees, that day's problem slopes and their estimated runout. ${s.overhead.length ? `About ${r10(s.overhead.reduce((t, o) => t + o.ft, 0))} ft of it is below other slopes over 30 degrees. ` : ''}About ${s.miles.toFixed(1)} miles, ${r10(s.up)} ft up, ${r10(s.down)} ft down.`; };
function layer(p) { // same shading rule the forecast map uses: join neighbouring sectors and matching bands
  const g = []; for (const b of BANDS) { const on = DIRS.map((d, i) => p.location.includes(d + ' ' + b) ? i : -1).filter(i => i >= 0), k = on.join(), z = g[g.length - 1]; if (z && k && z.k === k) z.to = HIGH[b]; else g.push({ k, on, from: LOW[b], to: HIGH[b] }); }
  const asp = on => { if (on.length === 8) return ['']; const has = i => on.includes((i + 8) % 8), o = []; for (const i of on) if (!has(i - 1)) { let j = i; while (has(j + 1)) j++; o.push(`a${Math.ceil((i * 45 - 22.5 + 360) % 360)}-${Math.ceil((j * 45 + 22.5) % 360)}`); } return o; };
  return g.filter(x => x.k).flatMap(x => asp(x.on).map(a => `s30-60${a}e${x.from}-${x.to}fc`));
}
function caltopo() {
  const { r, q, P } = last, d = day(), F = [], add = (geometry, properties) => F.push({ type: 'Feature', id: crypto.randomUUID(), geometry, properties }), mk = (ll, title, color, description = '') => add({ type: 'Point', coordinates: ll }, { title, description, 'marker-symbol': 'point', 'marker-color': color, 'marker-size': 1, class: 'Marker' });
  P.probs.forEach((p, i) => add(null, { title: `${d} ${p.name} (${CN[i % 5]})`, alias: 'sc_' + layer(p).map(a => a + COLORS[i % 5]).join('p'), class: 'ConfiguredLayer' }));
  const line = r.runs.flatMap((x, i) => i ? x.line.slice(1) : x.line); add({ type: 'LineString', coordinates: line }, { title: `DRAFT tour line (${d} forecast)`, description: about(), stroke: '#0055FF', 'stroke-width': 4, 'stroke-opacity': 1, pattern: 'solid', class: 'Shape' });
  q.points.forEach(p => mk([p.lon, p.lat], p.name, '#FF0000')); r.stats.transitions.forEach(t => mk(t.ll, t.to === 'down' ? 'Skins off' : 'Skins on', '#0055FF', `About ${r10(t.ft)} ft`));
  r.stats.overhead.forEach(o => mk(o.ll, 'Check: below 30+ degree slopes', '#FFAA00', `About ${r10(Math.max(10, o.ft))} ft of the line here is below slopes over 30 degrees that are not in the day's problem list.`));
  return JSON.stringify({ type: 'FeatureCollection', features: F }, null, 1);
}
function gpx() {
  const { r, q } = last, w = (ll, n) => `<wpt lat="${ll[1].toFixed(6)}" lon="${ll[0].toFixed(6)}"><name>${esc(n)}</name></wpt>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Tahoe tour line planner" xmlns="http://www.topografix.com/GPX/1/1">\n${q.points.map(p => w([p.lon, p.lat], p.name)).join('\n')}\n${r.stats.transitions.map(t => w(t.ll, t.to === 'down' ? 'Skins off' : 'Skins on')).join('\n')}\n${r.stats.overhead.map(o => w(o.ll, 'Check: below 30+ degree slopes')).join('\n')}\n<trk><name>DRAFT tour line (${day()} forecast)</name><desc>${esc(about())}</desc><trkseg>\n${r.runs.flatMap((x, i) => i ? x.line.slice(1) : x.line).map(([o, a]) => `<trkpt lat="${a}" lon="${o}"/>`).join('\n')}\n</trkseg></trk>\n</gpx>\n`;
}
render(); load(); setInterval(load, 18e5); setInterval(() => { if (P && !current()) status(); }, 60000);
})();
