// GET /api/map/geojson
// Prebuilt block-side GeoJSON for the /map view. Fetches the street-sweeping rows
// for the configured bbox, groups them into per-side offset lines, and returns a
// FeatureCollection. Colors are NOT computed here — the client does that from the
// current time so panning/recoloring is instant. Sweep data is near-static, so we
// lean on the Vercel CDN cache (s-maxage) and only hit Socrata + turf on a miss.

import { fetchSweepingBbox } from '../../lib/sf-data.js';
import { buildBlockSideFeatures } from '../../lib/map-build.js';
import { BBOX } from '../../lib/map-config.js';

export default async function handler(req, res) {
  try {
    const rows = await fetchSweepingBbox(BBOX);
    const features = buildBlockSideFeatures(rows);

    const body = {
      type: 'FeatureCollection',
      built_at: new Date().toISOString(),
      bbox: BBOX,
      features,
    };

    // Cache at the CDN ~a week; serve stale instantly while refreshing. The
    // function body only runs on a cache miss.
    res.setHeader('Cache-Control', 's-maxage=604800, stale-while-revalidate=86400');
    res.setHeader('Content-Type', 'application/json');
    res.status(200).send(JSON.stringify(body));
  } catch (err) {
    console.error('map/geojson error:', err);
    res.status(500).json({ error: err.message });
  }
}
