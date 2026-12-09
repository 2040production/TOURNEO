<<<<<<< HEAD
const CACHE_NAME = 'tourneo-pwa-v16-sidebar-dashboard';
=======
const CACHE_NAME = 'tourneo-pwa-v15-dashboard-tabs';
>>>>>>> 7ff2e462f3b04f244b476c08c63c593905267fc8

const APP_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.ico',
  './css/style.css?v=20261207-mobile',
  './css/calculator-modal.css?v=20261207-mobile',
  './admin.html',
  './driver.html',
<<<<<<< HEAD
  './css/admin.css?v=20261210-v16-sidebar',
=======
  './css/admin.css?v=20261210-v15-orbit',
>>>>>>> 7ff2e462f3b04f244b476c08c63c593905267fc8
  './css/workflows.css',
  './assets/tourneo.svg',
  './js/config.js?v=1',
  './js/supabase.js?v=1',
  './js/admin.js?v=20261210-sales-visual',
<<<<<<< HEAD
  './js/admin-tabs.js?v=20261210-v16-sidebar',
=======
  './js/admin-tabs.js?v=20261210-v15-orbit',
>>>>>>> 7ff2e462f3b04f244b476c08c63c593905267fc8
  './js/driver.js',
  './js/auth.js?v=20261210-auth-fix',
  './js/parser.js?v=20261207-mobile',
  './js/app.js?v=20261207-mobile',
  './js/calculator.js?v=20261207-mobile',
  './js/pwa.js?v=3',
  './assets/images/app-icon-180.png',
  './assets/images/app-icon-192.png',
  './assets/images/app-icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith('tourneo-pwa-') && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response && response.ok) {
            const copy = response.clone();
            // Cache chaque page sous sa propre URL : admin.html ne doit
            // jamais écraser index.html (et inversement).
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cachedPage = await caches.match(request);
          if (cachedPage) return cachedPage;

          // Repli sur l'accueil uniquement pour la racine du site.
          if (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
            return (await caches.match('./index.html')) || Response.error();
          }
          return Response.error();
        })
    );
    return;
  }

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(cached => {
      const network = fetch(request)
        .then(response => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache =>
              cache.put(request, copy)
            );
          }
          return response;
        })
        .catch(() => cached);

      return cached || network;
    })
  );
});
