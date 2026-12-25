const CACHE_NAME = 'tourneo-pwa-v134-partners';

const APP_FILES = [
  './js/partner-jobs.js',
  './css/partner-jobs.css',
  './css/driver-planner-announcement.css?v=1',
  './js/driver-planner-announcement.js?v=1',
  './js/tour-recap-copy.js?v=1',
  './js/web-push-config.js?v=1',
  './js/web-push.js?v=4',
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css?v=20261207-mobile',
  './css/calculator-modal.css?v=20261207-mobile',
  './admin.html',
  './js/order-filter.js?v=2',
  './css/order-filter.css?v=2',
  './js/mobile-fit.js?v=5',
  './css/mobile-fit.css?v=5',
  './css/net-profit.css?v=2',
  './js/order-hold.js?v=20261216-hold-4',
  './css/order-hold.css?v=3',
  './css/chat-receipts.css?v=2',
  './js/chat-receipts.js?v=2',
  './css/mobile-swipe.css?v=20261216-1',
  './js/mobile-swipe.js?v=20261223-grid',
  './js/role-bell.js?v=1',
  './css/role-bell.css?v=1',
  './css/admin-bell.css?v=1',
  './js/admin-bell.js?v=2',
  './driver.html',
  './css/route-planner.css?v=5',
  './js/route-planner.js?v=5',
  './js/route-public.js?v=1',
  './assets/vendor/leaflet/leaflet.css',
  './assets/vendor/leaflet/leaflet.js',
  './js/realtime-lifecycle.js?v=1',
  './collaborator.html',
  './css/collaborators.css?v=20261216-request-summary-1',
  './js/collaborator.js?v=20261216-request-summary-1',
  './js/collaborator-admin.js?v=20261224-recap',
  './css/admin.css?v=20261224-correction',
  './css/workflows.css?v=20261212-driver-tours-1',
  './assets/tourneo.svg',
  './js/config.js?v=20261210-cali-chat-2',
  './js/supabase.js?v=20261217-session-2',
  './js/feedback.js?v=20261213-styled-feedback-1',
  './js/admin.js?v=20261224-correction',
  './js/admin-tabs.js?v=20261221-orders',
  './js/driver.js?v=20261217-session-1',
  './js/driver-ui.js?v=20261218-route-1',
  './js/auth.js?v=20261217-session-1',
  './js/parser.js?v=20261207-mobile',
  './js/app.js?v=20261207-mobile',
  './js/calculator.js?v=20261207-mobile',
  './js/pwa.js?v=5',
  './assets/images/app-icon-180.png',
  './assets/images/app-icon-192.png',
  './assets/images/app-icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_FILES.map(path => new Request(new URL(path, self.location.href), {cache: 'reload'}))))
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

  // Serve current scripts when online so an old page cannot mix with new markup.
  if (request.destination === 'script' || request.destination === 'style') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          try { const cache = await caches.open(CACHE_NAME); await cache.put(request, response.clone()); } catch (_) {}
        }
        return response;
      } catch (_) {
        return (await caches.match(request)) || new Response('', { status: 503 });
      }
    })());
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, url.pathname.endsWith('/admin.html') ? {cache: 'no-cache'} : {})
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

  const versionedAdminAsset = url.search.length > 0;
  event.respondWith(
    caches.match(request, { ignoreSearch: !versionedAdminAsset }).then(cached => {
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

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target=new URL(event.notification.data?.url || './',self.registration.scope);
  if(target.origin!==self.location.origin || !target.href.startsWith(self.registration.scope)) return;
  event.waitUntil((async()=>{
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const existing=clients.find(client=>client.url===target.href);
    if(existing)return existing.focus();
    return self.clients.openWindow(target.href);
  })());
});

self.addEventListener('push', event => {
  let payload={};
  try { payload=event.data?.json() || {}; } catch (_) {}
  const icon=new URL('assets/images/app-icon-192.png',self.registration.scope).href;
  event.waitUntil((async()=>{
    await self.registration.showNotification(payload.title||'Nouvelle notification',{
      body:payload.body||'Une mise à jour est disponible.',icon,tag:payload.tag,data:{url:self.registration.scope}
    });
    try {
      const notifications=await self.registration.getNotifications();
      await self.navigator.setAppBadge?.(notifications.length || 1);
    } catch (_) {}
  })());
});
