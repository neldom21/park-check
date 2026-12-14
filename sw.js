// Service worker for the /map PWA. Precaches the app shell so the map opens and
// re-colors offline; keeps the last GeoJSON via stale-while-revalidate; caches
// basemap tiles opportunistically.
//
// BUMP `CACHE` WHENEVER THE SHELL CHANGES. The shell is served cache-first, so a
// phone that has installed the PWA keeps running the OLD map.html and
// /lib/*.js — including map-config.js's DATA_VERSION — until this name changes.
// `activate` deletes every cache that isn't in this list, which is what actually
// evicts the stale shell and the stale GeoJSON stored alongside it.
//   v2 — /map draws both sides of each block (map-config DATA_VERSION 2)
//   v3 — SODA intersects() fix restores blockfaces crossing the bbox edge
//        (map-config DATA_VERSION 3)
//   v4 — "back by" trip mode (map.html, map-color.js, map-config.js); GeoJSON
//        unchanged, so DATA_VERSION stays 3
//   v5 — iPhone pop-ups: alerts panel in map.html + push handlers here;
//        GeoJSON unchanged, so DATA_VERSION stays 3
const CACHE = 'sfpark-map-v5';
const TILE_CACHE = 'sfpark-tiles-v1';

const SHELL = [
  '/map.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/lib/schedule.js',
  '/lib/map-config.js',
  '/lib/map-color.js',
  '/lib/sweep-format.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE && k !== TILE_CACHE).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // App navigations → serve the cached map shell.
  if (request.mode === 'navigate') {
    e.respondWith(caches.match('/map.html').then((r) => r || fetch(request)));
    return;
  }

  // Sweeping GeoJSON → stale-while-revalidate (instant + offline, refresh in bg).
  if (url.pathname === '/api/map/geojson') {
    e.respondWith(
      caches.open(CACHE).then(async (c) => {
        const cached = await c.match(request);
        const network = fetch(request)
          .then((res) => { if (res.ok) c.put(request, res.clone()); return res; })
          .catch(() => cached);
        return cached || network;
      }),
    );
    return;
  }

  // Other API calls (push key/enroll/test) must always hit the network: the
  // cache-first fallback below would freeze their first answer forever.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) return;

  // Basemap tiles → cache-first, fill a bounded-ish tile cache.
  if (/tile\.openstreetmap\.org$/.test(url.hostname)) {
    e.respondWith(
      caches.open(TILE_CACHE).then(async (c) => {
        const cached = await c.match(request);
        if (cached) return cached;
        const res = await fetch(request);
        if (res.ok) c.put(request, res.clone());
        return res;
      }),
    );
    return;
  }

  // Everything else (shell, leaflet) → cache-first.
  e.respondWith(caches.match(request).then((r) => r || fetch(request)));
});

// --- iPhone pop-ups (Web Push) ----------------------------------------------
// The server sends Declarative Web Push JSON ({ web_push: 8030, notification }).
// iOS 18.4+ displays that by itself; this handler covers older iOS (16.4-18.3)
// and other browsers, reading the same payload.
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { notification: { title: 'SF Parking', body: e.data?.text() } }; }
  const n = data.notification || data;
  e.waitUntil(
    self.registration.showNotification(n.title || 'SF Parking', {
      body: n.body || '',
      tag: n.tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: n.navigate || '/map' },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = e.notification.data?.url || '/map';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) if ('focus' in w) { w.navigate?.(target); return w.focus(); }
      return self.clients.openWindow(target);
    }),
  );
});
