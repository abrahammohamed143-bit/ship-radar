/* كاش بسيط للواجهة بس — بيانات AIS دايمًا من الشبكة، مفيش كاش لمواقع المراكب */
const CACHE = 'ship-radar-v1';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'vendor/leaflet.js', 'vendor/leaflet.css',
  'data/ports.json', 'manifest.webmanifest', 'icons/icon-192.png'
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;              // API والخريطة: شبكة مباشرة
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok && url.pathname.match(/\.(css|js|json|png|webmanifest)$/)) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match('index.html')))
  );
});
