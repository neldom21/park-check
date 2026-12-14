// SFMTA Digital Curb API (CDS 1.1) — https://www.sfmta.com/digital-curb-api-documentation
// Public, no auth. Two-step read: zones near a point -> the policies they cite.
//
// Behaviour verified live 2026-12-14 that CONTRADICTS the published docs:
//   * /zones IS paginated (page_size 500 + `links.next` cursor) even though the
//     docs say spatial queries return the full set. Ignoring `next` silently
//     drops curbs -- the same class of bug as the Socrata within_circle() miss.
//   * One policy id (50396405-...) is cited by ~every zone and 404s. Missing
//     policies are skipped, never fatal.
//   * /policies with no `ids` returns an EMPTY list, not the catalog.
//   * location_references[].side is always null: the side of the street is in
//     the geometry (each zone is a curb line, not a centerline), not a field.
//   * No week-of-month: days_of_month is empty everywhere, so alternating-week
//     sweeping arrives flattened to "every <day>". The Socrata sweeping dataset
//     stays authoritative for sweeping (see lib/rules.js).

const BASE = 'https://services.sfmta.com/streets/curbs';

// Half-width of the zone query box, degrees (~45m N-S, ~35m E-W). Zones are
// short (a block is split into 1-20m stretches), so a small box returns a
// block corner's worth; the along-street window in lib/curb-rules.js narrows it.
const HALF_DEG = 0.0004;
const MAX_PAGES = 20;
const POLICY_BATCH = 100;

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Curb API ${res.status} for ${url}: ${await res.text()}`);
  return res.json();
}

// Every curb zone intersecting a box around the point, following pagination.
export async function fetchCurbZones(lat, lng, half = HALF_DEG) {
  const params = new URLSearchParams({
    min_lat: lat - half, min_lng: lng - half,
    max_lat: lat + half, max_lng: lng + half,
    include_geometry: 'true',
  });
  let url = `${BASE}/zones?${params}`;
  const zones = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const json = await getJson(url);
    zones.push(...(json.data?.zones || []));
    const next = json.links?.next;
    // `next` comes back as a bare query string ("?min_lat=...&cursor=...").
    url = next ? new URL(next, `${BASE}/zones`).toString() : null;
  }
  return zones;
}

// Policies by id, batched. Ids the API doesn't know are simply absent.
export async function fetchCurbPolicies(ids) {
  const unique = [...new Set(ids)].filter(Boolean);
  const out = new Map();
  for (let i = 0; i < unique.length; i += POLICY_BATCH) {
    const batch = unique.slice(i, i + POLICY_BATCH);
    const json = await getJson(`${BASE}/policies?ids=${batch.join(',')}`);
    for (const p of json.data?.policies || []) out.set(p.curb_policy_id, p);
  }
  return out;
}

// Zones near the point with their policies attached: [{ ...zone, policies: [] }].
export async function fetchCurbNear(lat, lng) {
  const zones = await fetchCurbZones(lat, lng);
  const policies = await fetchCurbPolicies(zones.flatMap((z) => z.curb_policy_ids || []));
  return zones.map((z) => ({
    ...z,
    policies: (z.curb_policy_ids || []).map((id) => policies.get(id)).filter(Boolean),
  }));
}
