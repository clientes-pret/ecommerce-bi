// Guarda la app (no los datos) para que abra rápido y aguante cortes de señal. Siempre prueba la red primero.
const CACHE = 'reparto-v1';
const BASE = ['./', 'chofer.css?v=1', 'chofer.js?v=1', 'chofer-lib.js', 'camara.js', '../proveedores/config.js', '../assets/logo-white.png', 'icon-192.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(BASE)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  // Los pedidos al servidor (datos personales incluidos) nunca se guardan.
  if (e.request.method !== 'GET' || (u.origin !== location.origin && u.hostname !== 'cdn.jsdelivr.net')) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); }
    return r;
  }).catch(() => caches.match(e.request)));
});
