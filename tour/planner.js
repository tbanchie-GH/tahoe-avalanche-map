'use strict';
// The "Plan a tour" section of the page. index.html hands it the checked forecast with TourUI.forecast(P, layers).
window.TourUI = (() => {
const $ = i => document.getElementById(i), esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`), nf = n => Math.round(n).toLocaleString('en-US'), r10 = n => nf(Math.round(n / 10) * 10);
const DN = ['Not rated', 'Low', 'Moderate', 'Considerable', 'High', 'Extreme'], COLORS = ['A200FF', 'FF3D00', '00A89D', '0066FF', '8B4513'], LA = { timeZone: 'America/Los_Angeles' };
const time = z => new Date(z).toLocaleString('en-US', { ...LA, weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
let P = null, layers = [], pts = [], unused = [], adding = false, edited = false, job = 0, last = null, worker = null, map = null, drawn, pins, key, shade = null, Shade, FLAGS, ready = null;

// ---------- map, loaded only when the section comes near the screen ----------
const script = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s); });
const setup = () => ready ||= (async () => {
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/tour/vendor-leaflet.css'; const styled = new Promise(r => { css.onload = css.onerror = r; }); document.head.append(css);
  await Promise.all([styled, script('/tour/vendor-leaflet.js'), script('/tour/core.js')]); FLAGS = Tour.FLAGS;
  map = L.map('tmap', { zoomSnap: .5, scrollWheelZoom: false }).setView([39.0, -120.12], 10); map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  const usgs = n => L.tileLayer(`https://basemap.nationalmap.gov/arcgis/rest/services/${n}/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 16, maxZoom: 18, attribution: 'U.S. Geological Survey' }), topo = usgs('USGSTopo').addTo(map);
  L.control.layers({ 'Topo map': topo, 'Satellite': usgs('USGSImageryOnly') }, null, { position: 'topright' }).addTo(map); L.control.scale().addTo(map);
  drawn = L.layerGroup().addTo(map); pins = L.layerGroup().addTo(map); makeShade();
  key = L.control({ position: 'bottomright' }); key.onAdd = () => { const d = L.DomUtil.create('div'); d.id = 'key'; d.hidden = true; return d; }; key.addTo(map);
  map.on('click', e => { map.scrollWheelZoom.enable(); const p = { lat: e.latlng.lat, lon: e.latlng.lng }; if (!pts.length) pts.push({ name: 'Start', ...p }); else if (pts.length === 1) pts.push({ name: 'End', ...p }); else if (adding) { pts.splice(-1, 0, { name: next('Midpoint'), ...p }); adding = false; } else return; touched(); });
  map.getContainer().addEventListener('mouseleave', () => map.scrollWheelZoom.disable());
  fetch('/tour/data.json').then(r => r.json()).then(d => L.polygon(d.zone.map(r => r.map(([o, a]) => [a, o])), { color: '#241a36', weight: 2, dashArray: '6 5', fill: false, interactive: false }).addTo(map)).catch(() => {});
  render();
})().catch(e => { ready = null; throw e; });
const hex = h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
const makeShade = () => { Shade = L.GridLayer.extend({ // colours each screen pixel from the 5 m hazard grid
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
}); };

// ---------- points ----------
// pts is the tour in order: the first point is the start, the last is the end, and everything between is a stop.
const MAX = 10, next = k => { let n = k === 'End' && !pts.some(p => /^end$/i.test(p.name)) ? '' : 1; if (k === 'End' && n) n = 2; while (pts.some(p => p.name.toLowerCase() === `${k} ${n}`.trim().toLowerCase())) n++; return `${k} ${n}`.trim(); };
const touched = () => { edited = true; reset(); render(); };
function render() {
  if (!map) return; pins.clearLayers(); $('pts').innerHTML = '';
  pts.forEach((p, i) => {
    const cls = !i ? 'Start' : i === pts.length - 1 ? 'End' : 'Stop', tx = cls === 'Stop' ? i : cls[0], nm = esc(p.name);
    L.marker([p.lat, p.lon], { draggable: true, title: p.name, alt: p.name, icon: L.divIcon({ className: '', iconSize: [26, 26], html: `<div class="dot ${cls}">${tx}</div>` }) }).on('dragend', e => { const q = e.target.getLatLng(); p.lat = q.lat; p.lon = q.lng; touched(); }).addTo(pins);
    const li = document.createElement('li'); li.innerHTML = `<span class="dot ${cls}" aria-hidden="true">${tx}</span><span>${nm}</span>${i > 1 ? `<button class="up" aria-label="Move ${nm} earlier">Earlier</button>` : ''}<button class="rm" aria-label="Remove ${nm}">Remove</button>`;
    li.querySelector('.rm').onclick = () => { pts.splice(i, 1); touched(); }; const up = li.querySelector('.up'); if (up) up.onclick = () => { [pts[i - 1], pts[i]] = [pts[i], pts[i - 1]]; touched(); }; $('pts').append(li);
  });
  const both = pts.length > 1; if (!both) adding = false;
  $('hint').textContent = !pts.length ? 'Or skip CalTopo and click this map to set your start.' : !both ? 'Now click where you want to end.' : adding ? 'Click the map to place the midpoint.' : `The line visits your points in this order. Drag a point to move it.${unused.length ? ` Markers not used: ${unused.join(', ')}. To use one as a stop, give it a number, such as Midpoint 1.` : ''}`;
  $('edit').hidden = !pts.length; $('mid').disabled = !both || pts.length >= MAX; $('loop').disabled = pts.length >= MAX; $('mid').setAttribute('aria-pressed', adding); $('redraw').hidden = !both || !edited;
  map.getContainer().style.cursor = both && !adding ? '' : 'crosshair';
}
function reset() { job++; if (worker && !$('busy').hidden) { worker.terminate(); worker = null; } $('busy').hidden = true; $('read').disabled = false; last = null; $('out').hidden = true; if (!map) return; drawn.clearLayers(); if (shade) { shade.remove(); shade = null; } key.getContainer().hidden = true; }

// ---------- reading the saved CalTopo map ----------
const oops = t => { throw { plain: t }; };
function mapId(v) {
  v = v.trim(); const m = /caltopo\.com\/(?:m|map)\/([a-z0-9]{3,10})(?![a-z0-9.])/i.exec(v) || /^([a-z0-9]{4,10})$/i.exec(v); if (m) return m[1].toUpperCase();
  if (/caltopo\.com\/map\.html/i.test(v)) oops('That map isn’t saved yet. Save it in CalTopo, then copy its new link. It looks like caltopo.com/m/ABC12.');
  oops('Paste the link of your saved CalTopo map. It looks like caltopo.com/m/ABC12.');
}
// A map can have several ends, such as End and End 2: the tour carries on through each, and the last one is the finish.
// Midpoints keep their order and so do ends. How they mix is whichever makes the shortest trip; the page shows the order and lets people change it.
function take(a) {
  const num = p => +(p.name.match(/\d+/) || [1])[0], isS = /^\s*start/i, isE = /^\s*(z?end|finish|dest)/i, pick = re => a.filter(p => re.test(p.name)).sort((x, y) => num(x) - num(y)), s = pick(isS), e = pick(isE), m = a.filter(p => !isS.test(p.name) && !isE.test(p.name)).sort((x, y) => num(x) - num(y));
  if (!s.length || !e.length) oops(`That map has no marker named ${!s.length && !e.length ? 'Start or End' : !s.length ? 'Start' : 'End'}. Name your markers in CalTopo, then read the map again.`);
  if (s.length > 1) oops('That map has more than one Start. Keep one, then read the map again.'); if (1 + m.length + e.length > MAX) oops(`That map has more than ${MAX} tour points. Remove some, then read the map again.`);
  for (const l of [m, e]) for (let i = 1; i < l.length; i++) if (num(l[i]) === num(l[i - 1])) oops(`“${l[i - 1].name}” and “${l[i].name}” have the same number, so their order isn’t clear. Number them, such as Midpoint 1 and Midpoint 2, then read the map again.`);
  const last = e[e.length - 1], ends = e.slice(0, -1), len = (p, q) => Math.hypot((p.lon - q.lon) * Math.cos(p.lat * Math.PI / 180), p.lat - q.lat);
  let best = null; const walk = (i, j, o, d) => { const p = o[o.length - 1]; if (best && d >= best.d) return; if (i === m.length && j === ends.length) { d += len(p, last); if (!best || d < best.d) best = { d, o: [...o, last] }; return; }
    if (i < m.length) walk(i + 1, j, [...o, m[i]], d + len(p, m[i])); if (j < ends.length) walk(i, j + 1, [...o, ends[j]], d + len(p, ends[j])); };
  walk(0, 0, [s[0]], 0); pts = best.o.map(p => ({ name: p.name, lat: p.lat, lon: p.lon })); edited = false; adding = false;
}
async function read() {
  reset(); const id = job; let mid;
  try {
    mid = mapId($('link').value); busy('Reading your CalTopo map'); await setup().catch(() => oops('The map could not be loaded. Check your connection and try again.'));
    const r = await fetch('/api/caltopo?id=' + mid, { cache: 'no-store' }).catch(() => null), j = await r?.json().catch(() => null); if (id !== job) return;
    if (r?.status === 404 && j?.error === 'closed') oops('CalTopo won’t show that map. Check the link, and in CalTopo set the map’s sharing to URL so anyone with the link can view it.');
    if (!r?.ok || !j) oops('CalTopo didn’t answer. Try again in a minute, or click your points on this map instead.');
    take(j.points); try { localStorage.tourMap = 'https://caltopo.com/m/' + mid; } catch {} $('read').textContent = 'Read the map again and redraw';
    unused = j.unused || []; render(); fit(pts.map(p => [p.lat, p.lon])); draw();
  } catch (e) { if (id !== job) return; done(); if (!e.plain) console.warn(e); show(`<div class="note red"><p>${esc(e.plain || 'Something went wrong. Try again.')}</p></div>`); }
}
const fit = a => map.fitBounds(L.latLngBounds(a).pad(.15), { maxZoom: 16, animate: false }); // no animation: it stalls when the tab is in the background

// ---------- drawing ----------
const busy = t => { $('busy').hidden = false; $('busy').firstChild.textContent = t; $('read').disabled = true; $('redraw').disabled = true; }, done = () => { $('busy').hidden = true; $('read').disabled = false; $('redraw').disabled = false; };
function draw() {
  if (!P || new Date(P.expires_time) <= new Date()) return; reset(); const id = ++job, q = { id, points: pts.map(p => ({ ...p })), problems: P.probs.map(p => ({ name: p.name, location: p.location })) };
  busy('Starting'); worker ||= new Worker('/tour/worker.js');
  worker.onerror = () => { done(); worker = null; show('<div class="note red"><p>The line could not be worked out on this device. Reload the page and try again.</p></div>'); };
  worker.onmessage = ({ data: m }) => { if (m.id !== job) return; if (m.say) { $('busy').firstChild.textContent = m.say; return; } done(); if (m.error) { console.warn(m.detail); if (m.at) { spot([m.at.lon, m.at.lat], '#ed1c24', m.at.name); fit([...pts, m.at].map(p => [p.lat, p.lon])); } show(`<div class="note red"><p>${esc(m.error)}</p></div>`); } else result(m.result, q); };
  worker.postMessage(q);
}
const show = h => { $('out').innerHTML = h; $('out').hidden = false; $('out').focus({ preventScroll: true }); $('out').scrollIntoView({ block: 'nearest' }); };
const KIND = { problem: 'today’s problem slopes', runout: 'estimated runout below a problem slope', steep: 'a slope over 30°', water: 'a lake or river', outside: 'the edge of the forecast area' };
const spot = (ll, color, label) => L.circleMarker([ll[1], ll[0]], { radius: 9, color: '#1d1529', weight: 2, fillColor: color, fillOpacity: 1 }).bindTooltip(label).addTo(drawn);
const expiry = () => `Built from the forecast issued ${time(P.published_time)}. Don’t use it after ${time(P.expires_time)}.`;
function result(r, q) {
  if (r.grid) { shade = new Shade({ grid: r.grid, pane: 'overlayPane', maxZoom: 18 }).addTo(map); shade.getContainer().style.zIndex = 0;
    const k = key.getContainer(); k.hidden = false; k.innerHTML = P.probs.map((p, i) => [`#${COLORS[i % 5]}`, p.name]).concat([['#f7941e', 'Runout from those, estimated'], ['#5a5064', 'Other slopes over 30°'], ['#ffe13c', 'Below other slopes over 30°']]).map(([c, t]) => `<div><i style="background:${c}"></i>${esc(t)}</div>`).join(''); }
  if (!r.ok) {
    (r.blocks || []).forEach(b => spot([b.lon, b.lat], '#ed1c24', 'In the way: ' + KIND[b.kind]));
    show(`<h2>No line drawn</h2><div class="note red"><p><b>${esc(r.reason)}</b></p>${r.detail ? `<p>${esc(r.detail)}</p>` : ''}${r.blocks?.length && !/Move it/.test(r.reason) ? `<p>In the way: ${[...new Set(r.blocks.map(b => KIND[b.kind]))].join(', ')}. The red dots on the map show where.</p>` : ''}</div>${r.moves?.length ? `<p>The nearest spot the line can use:</p><ul>${r.moves.map(m => `<li>${esc(m.name)}: about ${nf(m.ft)} ft ${m.dir}</li>`).join('')}</ul><div class="row"><button class="main" id="mv">Move ${r.moves.length > 1 ? 'them' : esc(r.moves[0].name)} there and redraw</button></div><p class="by">Check the new spot on the map. It only changes here, not in your CalTopo map.</p>` : '<p>Try a midpoint that leads around it, or a different destination. If you change the CalTopo map, read it again here.</p>'}`);
    if (r.moves?.length) $('mv').onclick = () => { for (const m of r.moves) { const p = pts.find(p => p.name === m.name); if (p) { p.lat = m.lat; p.lon = m.lon; } } touched(); draw(); };
    if (r.blocks?.length) fit([...q.points.map(p => [p.lat, p.lon]), ...r.blocks.map(b => [b.lat, b.lon])]); return;
  }
  last = { r, q, P, layers }; const top = Math.max(...Object.values(P.danger[0])), s = r.stats, ll = l => l.map(([o, a]) => [a, o]);
  for (const x of r.runs) L.polyline(ll(x.line), { color: '#fff', weight: 8, opacity: .9, interactive: false }).addTo(drawn);
  for (const x of r.runs) L.polyline(ll(x.line), { color: '#0b57e3', weight: 4, dashArray: x.mode === 'down' ? '9 7' : null }).bindTooltip(x.mode === 'up' ? 'Climb' : 'Descent').addTo(drawn);
  s.overhead.forEach(o => spot(o.ll, '#ffc21a', `Below slopes over 30° for ${r10(o.ft)} ft`)); s.transitions.forEach(t => spot(t.ll, '#fff', t.to === 'down' ? 'Skins off' : 'Skins on'));
  edited = false; render(); fit(r.runs.flatMap(x => ll(x.line)));
  const weak = [...s.overhead.map((o, i) => `<li><button data-o="${i}">About ${r10(Math.max(10, o.ft))} ft of the line</button>, at ${r10(o.lo)}${o.hi - o.lo > 20 ? ` to ${r10(o.hi)}` : ''} ft, is below slopes over 30° that aren’t in today’s problem list.</li>`), `<li>Its closest pass to avoided terrain is about ${r10(Math.max(10, s.nearFt))} ft. The steepest mapped ground it crosses is ${Math.floor(s.maxSlope)}°.</li>`,
    ...(s.streams.length ? [`<li>It crosses ${s.streams.length === 1 ? 'a mapped stream' : s.streams.length + ' mapped streams'}${s.streams.some(x => x.name) ? `, including ${[...new Set(s.streams.map(x => x.name).filter(Boolean))].map(esc).join(', ')}` : ''}. Snow bridges were not checked.</li>`] : []), ...(s.coarseFt > 100 ? [`<li>About ${r10(s.coarseFt)} ft of it uses less detailed elevation data.</li>`] : []), ...r.notes.map(n => `<li>${esc(n)}</li>`)];
  show(`<h2>Draft line drawn</h2><div class="note${top > 3 ? ' red' : ''}"><p><b>This is a planning draft, not a safe route.</b> ${esc(expiry())}</p>${top > 3 ? `<p>Danger is ${DN[top].toLowerCase()} today. Staying off mapped slopes is not enough on a day like this.</p>` : ''}</div>
<dl><div><dt>Distance</dt><dd>${s.miles.toFixed(1)} <small>miles</small></dd></div><div><dt>High point</dt><dd>${r10(s.high.ft)} <small>ft</small></dd></div><div><dt>Climb</dt><dd>${r10(s.up)} <small>ft</small></dd></div><div><dt>Descent</dt><dd>${r10(s.down)} <small>ft</small></dd></div></dl>
<p><b>${s.transitions.length ? `${s.transitions.length} transition${s.transitions.length > 1 ? 's' : ''}` : 'No transitions'}</b>${s.transitions.length ? ': ' + s.transitions.map(t => `skins ${t.to === 'down' ? 'off' : 'on'} at ${r10(t.ft)} ft`).join(', ') : ''}.</p>
<div id="chart"></div><p class="by" id="readout">Solid line: climb. Dashed line: descent.${s.overhead.length ? ' Yellow: below other steep slopes.' : ''}</p>
<h3>Check these yourself</h3><ul class="weak">${weak.join('')}</ul>
<div class="row"><a class="btn main" id="ct" target="_blank" rel="noopener">Open the line in CalTopo</a></div><div class="row"><button id="cp">Copy that link</button><button id="gpx">Download GPX</button></div><p class="by" id="cpm" role="status">It opens as a new CalTopo map with the line, your points, the problem slopes, creek crossings, and the estimated runout within a mile of the line. Save it there to keep it.</p>`);
  document.querySelectorAll('[data-o]').forEach(b => { b.onclick = () => { const o = s.overhead[b.dataset.o]; map.setView([o.ll[1], o.ll[0]], 16); }; });
  const url = caltopo(); $('ct').href = url; $('gpx').onclick = () => save(`tour-line-${day()}.gpx`, gpx(), 'application/gpx+xml');
  $('cp').onclick = async () => { try { await navigator.clipboard.writeText(url); $('cpm').textContent = 'Link copied. Anyone can open it. The line is only good until the forecast expires.'; } catch { $('cpm').textContent = 'Copying was blocked. Open the map and copy its address instead.'; } }; chart(r);
}
function chart(r) {
  const p = r.profile, W = 364, H = 150, l = 44, b = 20, t = 8, X = p[p.length - 1][0], lo = Math.floor(Math.min(...p.map(q => q[1])) / 100) * 100, hi = Math.ceil(Math.max(...p.map(q => q[1])) / 100) * 100, x = m => l + m / X * (W - l - 6), y = f => t + (1 - (f - lo) / (hi - lo || 1)) * (H - t - b);
  let paths = '', i = 0; while (i < p.length) { let j = i; while (j + 1 < p.length && p[j + 1][2] === p[i][2]) j++; const seg = p.slice(i, Math.min(j + 2, p.length)); paths += `<path d="M${seg.map(q => x(q[0]).toFixed(1) + ' ' + y(q[1]).toFixed(1)).join('L')}" fill="none" stroke="light-dark(#0b57e3,#7fb0ff)" stroke-width="2.5" ${p[i][2] ? 'stroke-dasharray="6 4"' : ''}/>`; i = j + 1; }
  $('chart').innerHTML = `<svg id="prof" viewBox="0 0 ${W} ${H}" role="img" aria-label="Elevation along the line, from ${nf(lo)} to ${nf(hi)} feet">${r.stats.overhead.map(o => `<rect x="${x(o.from)}" y="${t}" width="${Math.max(3, x(o.to) - x(o.from))}" height="${H - t - b}" fill="#ffc21a" opacity=".55"/>`).join('')}<path d="M${l} ${y(lo)}H${W - 6}M${l} ${y(hi)}H${W - 6}" stroke="var(--line)"/><text x="${l - 6}" y="${y(hi) + 8}" text-anchor="end">${nf(hi)}</text><text x="${l - 6}" y="${y(lo)}" text-anchor="end">${nf(lo)}</text><text x="${l}" y="${H - 4}">0</text><text x="${W - 6}" y="${H - 4}" text-anchor="end">${(X / 1609.344).toFixed(1)} miles</text>${paths}<path id="cur" stroke="var(--ink)" d=""/></svg>`;
  const flat = r.runs.flatMap(q => q.line), cum = [0]; for (let k = 1; k < flat.length; k++) cum.push(cum[k - 1] + map.distance([flat[k - 1][1], flat[k - 1][0]], [flat[k][1], flat[k][0]]));
  let dot = null; const txt = $('readout').textContent, sv = $('prof');
  sv.onpointermove = e => { const bx = sv.getBoundingClientRect(), f = Math.max(0, Math.min(1, ((e.clientX - bx.left) * W / bx.width - l) / (W - l - 6))), q = p.reduce((a, c) => Math.abs(c[0] - f * X) < Math.abs(a[0] - f * X) ? c : a), d = f * cum[cum.length - 1]; let k = cum.findIndex(v => v >= d); k = Math.max(1, k); const u = (d - cum[k - 1]) / (cum[k] - cum[k - 1] || 1), at = [flat[k - 1][1] + (flat[k][1] - flat[k - 1][1]) * u, flat[k - 1][0] + (flat[k][0] - flat[k - 1][0]) * u];
    $('cur').setAttribute('d', `M${x(q[0])} ${t}V${H - b}`); $('readout').textContent = `${(q[0] / 1609.344).toFixed(1)} miles in, ${nf(q[1])} ft, ${q[2] ? 'descent' : 'climb'}`; if (!dot) dot = L.circleMarker(at, { radius: 7, color: '#fff', weight: 3, fillColor: '#0b57e3', fillOpacity: 1, interactive: false }).addTo(drawn); else dot.setLatLng(at); };
  sv.onpointerleave = () => { $('cur').setAttribute('d', ''); $('readout').textContent = txt; if (dot) { dot.remove(); dot = null; } };
}

// ---------- output ----------
const day = () => new Date(last.P.published_time).toLocaleDateString('en-CA', LA);
function save(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
const about = () => { const { r, P } = last, s = r.stats; return `Planning draft, not a safe route. Built from the Sierra Avalanche Center forecast issued ${time(P.published_time)}, which expires ${time(P.expires_time)}. Don't use it after that. Stays off mapped slopes over 30 degrees, that day's problem slopes and their estimated runout. ${s.overhead.length ? `About ${r10(s.overhead.reduce((t, o) => t + o.ft, 0))} ft of it is below other slopes over 30 degrees. ` : ''}About ${s.miles.toFixed(1)} miles, ${r10(s.up)} ft up, ${r10(s.down)} ft down.`; };
// CalTopo draws only a shape's first ring. This joins every patch into one ring, going out and back along the same thin path between them, so nothing extra is filled.
function stitch(rings) {
  const left = rings.slice(1), order = [rings[0]], o = [...rings[0]];
  while (left.length) { const [x, y] = order[order.length - 1][0]; let k = 0, bd = Infinity; left.forEach((r, i) => { const d = (r[0][0] - x) ** 2 + (r[0][1] - y) ** 2; if (d < bd) { bd = d; k = i; } }); const r = left.splice(k, 1)[0]; order.push(r); o.push(...r); }
  for (let i = order.length - 2; i >= 0; i--) o.push(order[i][0]); return [o];
}
function caltopo() { // CalTopo opens whatever map objects its link carries, so no file is needed
  const { r, q, layers } = last, d = day(), F = [], rd = ([o, a]) => [+o.toFixed(5), +a.toFixed(5)], add = (geometry, properties) => F.push({ type: 'Feature', id: crypto.randomUUID(), geometry, properties }), mk = (ll, title, color, description = '') => add({ type: 'Point', coordinates: rd(ll) }, { title, description, 'marker-symbol': 'point', 'marker-color': color, 'marker-size': 1, class: 'Marker' });
  const line = r.runs.flatMap((x, i) => i ? x.line.slice(1) : x.line).map(rd); add({ type: 'LineString', coordinates: line }, { title: `DRAFT tour line (${d} forecast)`, description: about(), stroke: '#0055FF', 'stroke-width': 4, 'stroke-opacity': 1, pattern: 'solid', class: 'Shape' });
  q.points.forEach(p => mk([p.lon, p.lat], p.name, '#FF0000')); r.stats.transitions.forEach(t => mk(t.ll, t.to === 'down' ? 'Skins off' : 'Skins on', '#0055FF', `About ${r10(t.ft)} ft`));
  r.stats.overhead.forEach(o => mk(o.ll, 'Check: below 30+ degree slopes', '#FFAA00', `About ${r10(Math.max(10, o.ft))} ft of the line here is below slopes over 30 degrees that are not in the day's problem list.`));
  r.stats.streams.forEach(o => mk(o.ll, 'Creek crossing' + (o.name ? ': ' + o.name : ''), '#009AFF', 'The line crosses a mapped stream here. Snow bridges were not checked.'));
  const fill = (rings, title, color, description) => rings.length && add({ type: 'Polygon', coordinates: stitch(rings) }, { title, description, stroke: color, 'stroke-width': 1, 'stroke-opacity': 0, fill: color, 'fill-opacity': .35, class: 'Shape' });
  fill(r.shapes.below, 'Below other slopes over 30 degrees (yellow)', '#FFE13C', 'Estimate, within a mile of the line. A slide from a slope over 30 degrees that is not in the day\'s problem list could reach here.');
  fill(r.shapes.runout, 'Estimated runout from problem slopes (light orange)', '#F7941E', `Estimate, within a mile of the line, for the ${d} forecast. Measured at a 24 degree angle down from the problem slopes. It is not from the avalanche center, and a large slide can run farther.`);
  const b = L.latLngBounds(line.map(([o, a]) => [a, o])), c = b.getCenter(), z = Math.max(11, Math.min(15, Math.floor(map.getBoundsZoom(b))));
  return `https://caltopo.com/map.html#ll=${c.lat.toFixed(5)},${c.lng.toFixed(5)}&z=${z}&b=mbt&a=${layers.map(l => l.properties.alias).join(',')}&cl=${CT.pack({ cfglayers: layers, tour: F, area: [CT.area()] })}`;
}
function gpx() {
  const { r, q } = last, w = (ll, n) => `<wpt lat="${ll[1].toFixed(6)}" lon="${ll[0].toFixed(6)}"><name>${esc(n)}</name></wpt>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Tahoe tour line planner" xmlns="http://www.topografix.com/GPX/1/1">\n${q.points.map(p => w([p.lon, p.lat], p.name)).join('\n')}\n${r.stats.transitions.map(t => w(t.ll, t.to === 'down' ? 'Skins off' : 'Skins on')).join('\n')}\n${r.stats.overhead.map(o => w(o.ll, 'Check: below 30+ degree slopes')).join('\n')}\n<trk><name>DRAFT tour line (${day()} forecast)</name><desc>${esc(about())}</desc><trkseg>\n${r.runs.flatMap((x, i) => i ? x.line.slice(1) : x.line).map(([o, a]) => `<trkpt lat="${a}" lon="${o}"/>`).join('\n')}\n</trkseg></trk>\n</gpx>\n`;
}

// ---------- start ----------
$('go').onsubmit = e => { e.preventDefault(); read(); };
$('mid').onclick = () => { adding = !adding; render(); }; $('loop').onclick = () => { pts.push({ name: next('End'), lat: pts[0].lat + .00006, lon: pts[0].lon }); if (pts.length === 2) adding = true; touched(); };
$('clear').onclick = () => { pts = []; unused = []; edited = false; reset(); render(); }; $('redraw').onclick = draw;
try { $('link').value = localStorage.tourMap || ''; } catch {}
new IntersectionObserver((e, o) => { if (e.some(x => x.isIntersecting)) { o.disconnect(); setup().catch(() => { $('hint').textContent = 'The map could not be loaded. Reload the page to try again.'; }); } }, { rootMargin: '600px' }).observe($('tour'));
return { forecast(p, l) { const old = P?.published_time; P = p; layers = l; if (!p || (old && old !== p.published_time)) reset(); } };
})();
