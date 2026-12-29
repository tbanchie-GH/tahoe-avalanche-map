// Reads the named tour points from a CalTopo map that anyone with its link can view.
// Browsers may not read caltopo.com from another site, so this one step runs on Vercel. It returns only the points, and stores nothing.
// Start, End, and stops in numbered order under any short name: Midpoint 1, w1, WP 2, or just 3. A marker with an ordinary name, such as Parking, is left out.
const NAME = /^\s*(start|z?end|finish|destination|mid[\s-]?(point)?)[\s#.-]*\d*\s*$|^\s*[a-z]{0,12}[\s#.-]*\d{1,2}\s*$/i, OURS = /^(skins o(n|ff)|check: below|creek crossing)/i;
module.exports = async (req, res) => {
  const id = String(req.query.id || '').toUpperCase(), send = (code, body) => { res.setHeader('Cache-Control', 'no-store'); res.status(code).json(body); };
  if (!/^[A-Z0-9]{3,10}$/.test(id)) return send(400, { error: 'link' });
  try {
    const r = await fetch(`https://caltopo.com/api/v1/map/${id}/since/0`, { headers: { 'User-Agent': 'tahoe-avalanche-map/1.0', Accept: 'application/json' }, signal: AbortSignal.timeout(9000), redirect: 'error' });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    const f = j?.result?.state?.features;
    if (!Array.isArray(f)) return j && [401, 403, 404].includes(r.status) ? send(404, { error: 'closed' }) : send(502, { error: 'caltopo', status: r.status });
    const marks = f.filter(x => x?.geometry?.type === 'Point' && x.properties?.class === 'Marker'), title = x => String(x.properties.title || '').trim();
    const points = marks.filter(x => NAME.test(x.properties.title || ''))
      .map(x => ({ name: x.properties.title.trim(), lon: +x.geometry.coordinates[0], lat: +x.geometry.coordinates[1] })).filter(p => isFinite(p.lon) && isFinite(p.lat)).slice(0, 40);
    send(200, { id, points, unused: marks.map(title).filter(t => !NAME.test(t) && !OURS.test(t)).slice(0, 8).map(t => t.slice(0, 40) || 'unnamed marker') });
  } catch { send(502, { error: 'caltopo' }); }
};
