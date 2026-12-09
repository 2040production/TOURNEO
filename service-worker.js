<<<<<<< HEAD
const CACHE_NAME = 'tourneo-pwa-v8-central-stock';

const APP_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.ico',
  './css/style.css?v=20261207-mobile',
  './css/calculator-modal.css?v=20261207-mobile',
  './admin.html',
  './driver.html',
  './css/admin.css',
  './css/workflows.css',
  './assets/tourneo.svg',
  './js/config.js?v=1',
  './js/supabase.js?v=1',
  './js/admin.js?v=20261209-central-stock',
  './js/driver.js',
  './js/auth.js?v=20261209-auth2',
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

  // Ne pas intercepter les ressources externes.
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put('./index.html', copy));
          }
          return response;
        })
        .catch(async () => {
          const cachedPage = await caches.match('./index.html');
          return cachedPage || Response.error();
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
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || network;
    })
  );
});
=======
const CACHE_NAME = 'tourneo-pwa-v7-simple-orders';

const APP_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.ico',
  './css/style.css?v=20261207-mobile',
  './css/calculator-modal.css?v=20261207-mobile',
  './admin.html',
  './driver.html',
  './css/admin.css',
  './css/workflows.css',
  './assets/tourneo.svg',
  './js/config.js?v=1',
  './js/supabase.js?v=1',
  './js/admin.js?v=20261209-no-customer-name',
  './js/driver.js',
  './js/auth.js?v=20261209-auth2',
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

  // Ne pas intercepter les ressources externes.
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put('./index.html', copy));
          }
          return response;
        })
        .catch(async () => {
          const cachedPage = await caches.match('./index.html');
          return cachedPage || Response.error();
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
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || network;
    })
  );
});
>>>>>>> 2885a58 (fix: remove customer name from admin orders)
