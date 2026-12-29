// Runs the engine off the page's main thread, so the map stays responsive.
importScripts('/tour/vendor-geotiff.js', '/tour/core.js');
let data = null;
onmessage = async ({ data: q }) => {
  try {
    data ||= await fetch('/tour/data.json').then(r => { if (!r.ok) throw Error(); return r.json(); });
    const r = await Tour.plan(q, data, GeoTIFF, text => postMessage({ id: q.id, say: text }));
    postMessage({ id: q.id, result: r }, r.grid ? [r.grid.flag.buffer, r.grid.prob.buffer] : []);
  } catch (e) {
    const memory = /allocation|out of memory/i.test(e.message || '');
    postMessage({ id: q.id, at: e.at, error: e.plain ? e.message : memory ? 'This device ran out of memory. Try points closer together, or use a computer.' : 'The elevation data could not be loaded. Check your connection and try again.', detail: String(e.stack || e) });
  }
};
