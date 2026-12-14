// Hand-verified corrections to the SFMTA Digital Curb API.
//
// The curb inventory is not ground truth (the posted signs are), and in places
// it is simply wrong. When the owner checks a curb against its signs and the
// data disagrees, the correction lives here -- with who verified it and when --
// instead of being worked around in the interpretation logic.
//
// Each entry drops matching no-parking spans from zones lying ENTIRELY inside
// `bbox` on `street`. The box is drawn tight around one curb so that the
// same rules stay intact where they are real (e.g. the Dolores median).
// Worth also reporting each one to DigitalCurb@SFMTA.com.

export const CURB_OVERRIDES = [
  {
    id: 'dolores-west-14th-to-hidalgo',
    verified: '2026-12-14, owner, against the posted signs',
    street: 'DOLORES ST',
    // West curb from the 14th St corner to Hidalgo Ter (curb at lng
    // -122.42682..-122.42676). The median's nearest face is at -122.42671 and
    // must stay OUT: its Sunday rules are real.
    bbox: { west: -122.4269, east: -122.42674, south: 37.76705, north: 37.76785 },
    drop: [
      // Belongs to the median (parking there is Sunday-only); SF attached it
      // to the west curb as "no parking Sun all day / Sun 4:30pm-Mon 8am".
      { days: ['sun'] },
      // No such sign: the only restriction is Wed 7-8am street cleaning.
      { days: ['thu'], start: '07:00', end: '08:00' },
    ],
  },
];

const BAN = new Set(['no parking', 'no stopping']);

function inside(zone, b) {
  const coords = zone.geometry?.coordinates;
  if (!coords?.length) return false;
  return coords.every(([lng, lat]) => lng >= b.west && lng <= b.east && lat >= b.south && lat <= b.north);
}

function spanMatches(span, d) {
  const days = span.days_of_week || [];
  if (!days.length || !days.every((x) => d.days.includes(x))) return false;
  if (d.start && span.time_of_day_start !== d.start) return false;
  if (d.end && span.time_of_day_end !== d.end) return false;
  return true;
}

// Returns new zone objects; never mutates the input (policies are shared
// between zones by fetchCurbNear, so in-place edits would leak to other curbs).
export function applyCurbOverrides(zones, overrides = CURB_OVERRIDES) {
  if (!zones?.length) return zones;
  return zones.map((z) => {
    const hits = overrides.filter((o) => z.street_name === o.street && inside(z, o.bbox));
    if (!hits.length) return z;
    const drops = hits.flatMap((o) => o.drop);
    const policies = z.policies
      .map((p) => {
        // A span is removed only when every rule it governs is a ban; a policy
        // mixing parking and no-parking keeps its spans (conservative).
        if (!p.rules.every((r) => BAN.has(r.activity))) return p;
        const spans = p.time_spans.filter((s) => !drops.some((d) => spanMatches(s, d)));
        if (spans.length === p.time_spans.length) return p;
        return spans.length ? { ...p, time_spans: spans } : null;
      })
      .filter(Boolean);
    return { ...z, policies, overridden: hits.map((o) => o.id) };
  });
}
