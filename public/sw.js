// Minimal Service Worker enabling Android PWA installation & Google Maps Share Target.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // Always prefer fresh network responses for live maps, sync, and updates.
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
