(() => {
  const config = window.TOURNEO_CONFIG;
  if (!config || !window.supabase?.createClient) {
    console.error('TOURNEO: SDK Supabase ou configuration indisponible.');
    return;
  }
  // Conserver la connexion de l’onglet lors du passage au stockage persistant.
  try {
    const old = sessionStorage.getItem('tourneo-tab-auth-v1');
    if (old && !localStorage.getItem('tourneo-session-migrated-v2') && !localStorage.getItem('tourneo-persistent-auth-v2')) {
      const session = JSON.parse(old);
      if (session?.access_token && session?.refresh_token) localStorage.setItem('tourneo-persistent-auth-v2', old);
    }
    if (localStorage.getItem('tourneo-persistent-auth-v2')) localStorage.setItem('tourneo-session-migrated-v2','1');
    sessionStorage.removeItem('tourneo-tab-auth-v1');
  } catch (_) {}
  const key='tourneo-persistent-auth-v2';
  let primary,tab;
  try{primary=window.localStorage;primary.getItem(key)}catch{primary=null}
  try{tab=window.sessionStorage;tab.getItem(key)}catch{tab=null}
  if(!primary&&!tab){window.tourneoStorageBlocked=true;return}
  let retry;
  function warn(show){
    clearTimeout(retry);
    if(show)retry=setTimeout(promote,60000);
    const old=document.getElementById('session-storage-warning');
    if(!show){old?.remove();return}
    if(old||!document.body)return;
    const info=document.createElement('p');info.id='session-storage-warning';info.setAttribute('role','status');
    info.style.cssText='padding:12px;margin:0;background:#332744;color:#fff;text-align:center';
    info.textContent='Connexion temporaire. Gardez cet onglet ouvert et libérez de l’espace sur votre appareil.';
    document.body.prepend(info);
  }
  function promote(){
    try{
      const value=tab?.getItem(key);
      if(!value){warn(false);return}
      if(primary?.getItem(key)){tab.removeItem(key);warn(false);return}
      if(!primary)throw Error();
      primary.setItem(key,value);
      if(primary.getItem(key)===value){tab.removeItem(key);warn(false)}
    }catch{warn(true)}
  }
  promote();
  addEventListener('pageshow',promote);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)promote()});
  const storage={
    getItem(k){return primary?.getItem(k)??tab?.getItem(k)??null},
    setItem(k,v){
      try{
        if(!primary)throw Error();
        primary.setItem(k,v);
        if(primary.getItem(k)!==v)throw Error();
      }catch(error){
        if(!tab)throw error;
        tab.setItem(k,v);
        if(tab.getItem(k)!==v)throw error;
        primary?.removeItem(k);
        if(k===key)warn(true);
        return;
      }
      tab?.removeItem(k);
      if(k===key)warn(false);
    },
    removeItem(k){
      try{primary?.removeItem(k)}finally{tab?.removeItem(k)}
      if(k===key)warn(false);
    }
  };
  window.tourneoSupabase = window.supabase.createClient(
    config.supabaseUrl,
    config.supabasePublishableKey,
    { auth: {
      storageKey: 'tourneo-persistent-auth-v2',
      storage,
      autoRefreshToken: true, persistSession: true, detectSessionInUrl: true
    } }
  );
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('./service-worker.js').catch(error => console.warn('TOURNEO: mode installable indisponible.', error));
  }
})();
