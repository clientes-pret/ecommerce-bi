// Ingreso de mercadería instalable. Siempre va primero a la red (cada cambio publicado se ve al toque); solo sin
// señal abre la última copia de la pantalla. Los datos del conteo viven en el celular (localStorage), no acá.
const CACHE = 'ingreso-v1';
const ARCHIVOS = ['./', 'ingreso-calc.js', '../config.js'];
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((ks) => Promise.all(ks.filter((k) => k.startsWith('ingreso-') && k !== CACHE).map((k) => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); }
    return r;
  }).catch(() => caches.match(e.request).then((m) => m || (e.request.mode === 'navigate' ? caches.match('./') : undefined))));
});
