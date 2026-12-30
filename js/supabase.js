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
  // Never switch away from an existing persistent session on a transient write failure.
  const key='tourneo-persistent-auth-v2';
  let storage;
  try {
    storage=window.localStorage;
    if(!storage.getItem(key)){
      const probe=key+'-probe';
      storage.setItem(probe,'1');
      if(storage.getItem(probe)!=='1')throw Error('Storage unavailable');
      storage.removeItem(probe);
    }
  } catch {
    storage=null;
  }
  if(!storage){
    try {
      storage=window.sessionStorage;
      storage.setItem(key+'-probe','1');
      if(storage.getItem(key+'-probe')!=='1')throw Error('Storage unavailable');
      storage.removeItem(key+'-probe');
    }catch{window.tourneoStorageBlocked=true;return}
  }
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
