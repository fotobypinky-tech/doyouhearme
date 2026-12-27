// aplikace a už stažený terén fungují i bez signálu
const SHELL = 'dosah-app-v2', DEM = 'dosah-dem-v2';
const FILES = ['./', 'index.html', 'style.css', 'core.js', 'app.js', 'worker.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES))));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.pathname.includes('/terrarium/') || url.pathname.endsWith('.pbf')) {
    e.respondWith(caches.open(DEM).then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) c.put(e.request, res.clone());
      return res;
    }));
  } else if (url.origin === location.origin) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
  }
});
