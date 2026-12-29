# Tahoe avalanche map

A single page that loads the latest Sierra Avalanche Center forecast for Lake Tahoe each time it opens, and links to CalTopo with the slopes for each avalanche problem shaded.

`index.html` is the page. `tour/` holds the tour planner, which runs in the visitor's browser: `planner.js` is the page section, `core.js` finds the line, `data.json` lists the USGS elevation files, lakes and streams. `api/caltopo.js` is one small Vercel function that reads the named markers from a CalTopo map anyone with the link can view. There is no build step. Every push to `main` is published by Vercel.

Treeline elevations in the shading are estimates. The page is not affiliated with the Sierra Avalanche Center or CalTopo.
