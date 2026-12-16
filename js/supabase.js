(() => {
  const config = window.TOURNEO_CONFIG;
  if (!config || !window.supabase?.createClient) {
    console.error('TOURNEO: SDK Supabase ou configuration indisponible.');
    return;
  }
  window.tourneoSupabase = window.supabase.createClient(
    config.supabaseUrl,
    config.supabasePublishableKey,
    { auth: {
      storageKey: 'tourneo-tab-auth-v1',
      storage: window.sessionStorage,
      autoRefreshToken: true, persistSession: true, detectSessionInUrl: true
    } }
  );
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('./service-worker.js').catch(error => console.warn('TOURNEO: mode installable indisponible.', error));
  }
})();
