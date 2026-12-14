// App del depósito (armado.html) instalable. Siempre va primero a la red: así cada cambio publicado se ve
// al toque. Solo si no hay señal abre la última copia de la pantalla; los datos nunca se guardan.
const CACHE = 'armado-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((ks) => Promise.all(ks.filter((k) => k.startsWith('armado-') && k !== CACHE).map((k) => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copia = r.clone(); caches.open(CACHE).then((c) => c.put('armado.html', copia)); }
    return r;
  }).catch(() => caches.match('armado.html')));
});
