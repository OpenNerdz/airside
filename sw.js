// Airside service worker: lets the site open without signal and shows alert
// notifications (Android only shows page notifications through a worker).
// Site files are fetched fresh when online and served from this cache when not.
// The map code and coastline aren't pre-cached — they're only needed in the
// air, and the fetch handler below stores them on first use.
// Flight data isn't cached here; the page keeps its own last copy.
const CACHE = 'airside-v2';
const SHELL = [
  './', 'css/app.css?v=3',
  'js/results.js?v=3', 'js/search.js?v=3',
  'js/app.js?v=3', 'js/flight.js', 'js/watch.js', 'js/fr24.js', 'js/format.js', 'js/icons.js', 'js/adsb.js',
  'fonts/atkinson-hyperlegible-next.woff2', 'fonts/barlow-semi-condensed-600.woff2', 'fonts/barlow-semi-condensed-700.woff2',
  'favicon.svg', 'manifest.webmanifest', 'icons/icon-192.png',
];
const TIMEOUT = 4000; // airport wifi can hang; fall back to the cache instead of waiting

self.addEventListener('install', e => {
  // Per-file so one bad fetch can't stop the worker installing (offline + alerts ride on it).
  e.waitUntil(caches.open(CACHE)
    .then(c => Promise.allSettled(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => /^airside-v\d+$/.test(k) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const isPage = req.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = () => cache.match(isPage ? './' : req, { ignoreSearch: isPage });
    try {
      const res = await Promise.race([
        // Revalidate code on navigation even within the host's HTTP cache TTL.
        // The Cache Storage fallback still works when the network is down.
        fetch(req, isPage || req.destination === 'script' ? { cache: 'no-cache' } : {}),
        new Promise((_, reject) => setTimeout(() => reject(new Error('slow network')), TIMEOUT)),
      ]);
      if (res.ok) cache.put(isPage ? './' : req, res.clone());
      return res;
    } catch (err) {
      const hit = await cached();
      if (hit) return hit;
      throw err;
    }
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data?.url ?? self.registration.scope;
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const tab = open.find(c => c.url.startsWith(self.registration.scope));
    if (tab) { await tab.focus(); return tab.navigate(url); }
    return self.clients.openWindow(url);
  })());
});
