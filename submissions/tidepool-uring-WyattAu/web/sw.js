// the service worker: the shell cached for the install, the game live over WS
const CACHE = 'stormfall-v1';
const SHELL = ['./', './index.html', './app.js', './style.css', './sim.js'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.protocol === 'ws:' || url.protocol === 'wss:' || url.pathname.endsWith('/ws')) return;
  // network-first: the updates land immediately, the cache catches the offline
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok && SHELL.some((s) => url.pathname.endsWith(s.replace('./', '')))) {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return r;
      })
      .catch(() => caches.match(e.request).then((m) => m || caches.match('./index.html')))
  );
});
