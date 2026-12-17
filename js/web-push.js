(() => {
  const config=window.TOURNEO_PUSH_CONFIG;
  if(!config)return;
  const supported='serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const client=()=>window.tourneoSupabase || (typeof supabaseClient!=='undefined'?supabaseClient:null);
  const bytes=s=>Uint8Array.from(atob((s+'='.repeat((4-s.length%4)%4)).replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  async function session(){const db=client();if(!db)throw Error('Connexion indisponible.');const {data}=await db.auth.getSession();if(!data.session)throw Error('Connecte-toi pour activer les notifications.');return db;}
  async function register(){
    const db=await session();
    await navigator.serviceWorker.register(config.scope+'service-worker.js',{scope:config.scope,updateViaCache:'none'});
    const r=await navigator.serviceWorker.ready;
    const response=await fetch(config.endpoint,{headers:{apikey:config.key,Authorization:'Bearer '+config.key},cache:'no-store'});
    const {publicKey}=await response.json();if(!response.ok||!publicKey)throw Error('Serveur push non configuré.');
    let sub=await r.pushManager.getSubscription();
    if(!sub)sub=await r.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(publicKey)});
    const json=sub.toJSON();
    const {error}=await db.rpc('register_web_push',{p_endpoint:json.endpoint,p_p256dh:json.keys.p256dh,p_auth:json.keys.auth});
    if(error){await sub.unsubscribe();throw Error('Enregistrement impossible.');}
    localStorage.setItem(config.storage,'1');return sub;
  }
  async function disable(){
    const r=await navigator.serviceWorker.getRegistration(config.scope||'./');
    const sub=await r?.pushManager.getSubscription();
    if(sub){try{const db=await session();await db.rpc('unregister_web_push',{p_endpoint:sub.endpoint});}finally{await sub.unsubscribe();localStorage.removeItem(config.storage);}}
    localStorage.removeItem(config.storage);
  }
  window.tourneoPush={disable};
  function mount(){
    for(const panel of document.querySelectorAll('.account-bell-panel,.admin-bell-panel')){
      if(panel.querySelector('[data-push-toggle]'))continue;
      const button=document.createElement('button');button.type='button';button.dataset.pushToggle='';button.className='push-toggle';
      button.style.cssText='display:block;width:calc(100% - 24px);margin:10px 12px;padding:12px;border:1px solid #6650a0;border-radius:10px;background:#28213e;color:#f1eaff;cursor:pointer;font-weight:600';
      const note=document.createElement('small');note.setAttribute('role','status');note.style.cssText='display:block;padding:0 12px 10px;color:inherit';
      let render=()=>{button.textContent=localStorage.getItem(config.storage)&&Notification.permission==='granted'?'Désactiver les notifications push':'Activer les notifications push';};
      button.onclick=async()=>{
        button.disabled=true;note.textContent='';
        try{
          if(localStorage.getItem(config.storage)&&Notification.permission==='granted'){await disable();note.textContent='Notifications désactivées sur cet appareil.';}
          else{
            const permission=await Notification.requestPermission();
            if(permission!=='granted')throw Error('Autorise les notifications dans les réglages du navigateur.');
            await register();note.textContent='Notifications push activées sur cet appareil.';
          }
        }catch(e){note.textContent=e.message||'Activation impossible.';}finally{button.disabled=false;render();}
      };
      const test=document.createElement('button');test.type='button';test.textContent='Tester la notification';
      test.style.cssText=button.style.cssText;
      const updateTest=()=>{test.hidden=!localStorage.getItem(config.storage)||Notification.permission!=='granted';};
      test.onclick=async()=>{test.disabled=true;try{
        const db=await session();const {data,error}=await db.rpc('test_my_web_push');
        if(error)throw error;
        note.textContent=data?'Test envoyé. Il peut arriver dans la minute.':'Patiente une minute avant un nouveau test.';
      }catch{note.textContent='Test impossible. Vérifie la connexion et réessaie.';}finally{test.disabled=false;}};
      const previousRender=render;render=()=>{previousRender();updateTest();};
      render();panel.append(button,test,note);
    }
  }
  const clearBadge=()=>{if(document.visibilityState==='visible')navigator.clearAppBadge?.().catch(()=>{});};
  document.addEventListener('visibilitychange',clearBadge);
  clearBadge();
  async function showPushInfo(){
    try{
      const db=client();if(!db)return;
      const {data}=await db.auth.getSession();const user=data.session?.user;if(!user)return;
      const key='push-info-seen-v1:'+config.storage+':'+user.id;
      if(localStorage.getItem(key)||document.getElementById('push-info-notice'))return;
      const box=document.createElement('section');box.id='push-info-notice';box.setAttribute('role','dialog');box.setAttribute('aria-label','Information notifications');
      box.style.cssText='position:fixed;z-index:10000;bottom:calc(16px + env(safe-area-inset-bottom, 0px));left:50%;transform:translateX(-50%);width:min(420px,calc(100% - 24px));box-sizing:border-box;padding:18px;border:1px solid #7356a9;border-radius:16px;background:#1a2033;color:#f2efff;box-shadow:0 12px 35px #0007;font:14px/1.5 system-ui,sans-serif';
      const title=document.createElement('strong');title.textContent='🔔 Notifications disponibles';title.style.cssText='display:block;font-size:17px;margin-bottom:6px;color:#d7c6ff';
      const text=document.createElement('p');text.style.cssText='margin:0 0 12px';text.textContent="Avec l’application installée, tu peux recevoir les notifications même lorsqu’elle est fermée. Ouvre la cloche 🔔, puis choisis « Activer les notifications push » et autorise-les sur ton appareil.";
      const close=document.createElement('button');close.type='button';close.textContent='Compris';close.style.cssText='border:0;border-radius:10px;padding:10px 18px;background:#7553c9;color:white;font:600 14px system-ui;cursor:pointer;min-height:44px';
      close.onclick=()=>{localStorage.setItem(key,'1');box.remove();};box.append(title,text,close);document.body.append(box);
    }catch{}
  }
  document.addEventListener('DOMContentLoaded',()=>{
    if(supported){mount();new MutationObserver(mount).observe(document.body,{childList:true,subtree:true});}
    void showPushInfo();
    const db=client();if(db)db.auth.onAuthStateChange((event,session)=>{if(session&&event==='SIGNED_IN')setTimeout(()=>void showPushInfo(),0);});
    if(supported&&localStorage.getItem(config.storage)&&Notification.permission==='granted')void register().catch(()=>{});
  });
})();

