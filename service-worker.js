const CACHE_NAME = 'tourneo-pwa-v142-photo';

const APP_FILES = [
  './js/chat-media.js?v=20270101-photo',
  './assets/vendor/supabase-2.121.0.js',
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
  './js/order-filter.js?v=3',
  './css/order-filter.css?v=2',
  './js/mobile-fit.js?v=5',
  './css/mobile-fit.css?v=5',
  './css/net-profit.css?v=2',
  './js/order-hold.js?v=20270101-photo',
  './css/order-hold.css?v=3',
  './css/chat-receipts.css?v=2',
  './js/chat-receipts.js?v=2',
  './css/mobile-swipe.css?v=20261216-1',
  './js/mobile-swipe.js?v=20261223-grid',
  './js/role-bell.js?v=1',
  './css/role-bell.css?v=1',
  './css/admin-bell.css?v=1',
  './js/admin-bell.js?v=4',
  './driver.html',
  './css/route-planner.css?v=5',
  './js/route-planner.js?v=5',
  './js/route-public.js?v=1',
  './assets/vendor/leaflet/leaflet.css',
  './assets/vendor/leaflet/leaflet.js',
  './js/realtime-lifecycle.js?v=1',
  './collaborator.html',
  './css/collaborators.css?v=20261216-request-summary-1',
  './js/collaborator.js?v=20270101-photo',
  './js/collaborator-admin.js?v=20261224-recap',
  './css/admin.css?v=20261230-edit',
  './css/workflows.css?v=20261212-driver-tours-1',
  './assets/tourneo.svg',
  './js/config.js?v=20261210-cali-chat-2',
  './js/supabase.js?v=141',
  './js/feedback.js?v=20261213-styled-feedback-1',
  './js/admin.js?v=20270101-photo',
  './js/admin-tabs.js?v=20261221-orders',
  './js/driver.js?v=20270101-photo',
  './js/driver-ui.js?v=20261218-route-1',
  './js/auth.js?v=140',
  './js/parser.js?v=20241207-mobile',
  './js/app.js?v=20761207-mobile',
  './js/calculator.js?v=20267287-mobile',
  './js/pwa.js?v=5',
  './assets/images/app-icon-180.png',
  './assets/images/app-icon-192.png',
  './assets/images/app-icon-512.png'
];

// Only cache known static assets. Never store tracking links or arbitrary query strings.
const allowed=new Set(APP_FILES.map(path=>new URL(path,self.registration.scope).href));
const pageKey=url=>{
 const key=new URL(url);
 key.search='';key.hash='';
 if(key.href===self.registration.scope)key.pathname+='index.html';
 return allowed.has(key.href)?key.href:null;
};
async function removeOldVersions(){
 for(const name of await caches.keys()){
  const version=/^tourneo-pwa-v(\d+)(?:-|$)/.exec(name);
  if(version&&Number(version[1])<142)await caches.delete(name);
 }
}
async function preload(){
 const cache=await caches.open(CACHE_NAME);
 const files=[...allowed].filter(url=>url!==self.registration.scope);
 await cache.addAll(files.map(url=>new Request(url,{cache:'reload'})));
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
 try{await preload()}
 catch(error){
  if(error.name!=='QuotaExceededError')throw error;
  await removeOldVersions().catch(()=>{});
  try{await preload()}catch(retry){if(retry.name!=='QuotaExceededError')throw retry}
 }
 await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 await removeOldVersions().catch(()=>{});
 await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);
 if(request.method!=='GET'||!url.href.startsWith(self.registration.scope))return;
 const navigation=request.mode==='navigate';
 const key=navigation?pageKey(url):allowed.has(url.href)?url.href:null;
 if(!key)return;
 event.respondWith((async()=>{
  let response;
  try{response=await fetch(request,navigation?{cache:'no-cache'}:{})}
  catch(error){
   try{const hit=await caches.match(key,{cacheName:CACHE_NAME});if(hit)return hit}catch{}
   throw error;
  }
  if(response.ok&&!response.redirected&&key===url.href&&response.status===200){
   const copy=response.clone();
   event.waitUntil(caches.open(CACHE_NAME).then(c=>c.put(key,copy)).catch(()=>{}));
  }
  return response;
 })());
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
