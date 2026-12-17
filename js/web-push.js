(() => {
  const config=window.TOURNEO_PUSH_CONFIG;
  if(!config || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))return;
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
  document.addEventListener('DOMContentLoaded',()=>{
    mount();new MutationObserver(mount).observe(document.body,{childList:true,subtree:true});
    if(localStorage.getItem(config.storage)&&Notification.permission==='granted')void register().catch(()=>{});
  });
})();

