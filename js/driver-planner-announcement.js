(() => {
  const db = window.tourneoSupabase;
  if (!db) return;
  let checking = false;
  function show(user) {
    const key = 'tourneo-driver-planner-announcement-v1:' + user.id;
    try { if (localStorage.getItem(key)) return; } catch {}
    if (document.getElementById('driverPlannerAnnouncement')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'driverPlannerAnnouncement';
    dialog.className = 'driver-planner-announcement';
    dialog.setAttribute('aria-labelledby', 'driverPlannerAnnouncementTitle');
    dialog.innerHTML = `<button type="button" class="planner-announcement-close" aria-label="Fermer">×</button>
      <span class="planner-announcement-label">NOUVEAUTÉ TOURNEO</span>
      <h2 id="driverPlannerAnnouncementTitle">Planificateur de tournée</h2>
      <p>Un nouvel outil est disponible dans ton espace livreur pour préparer et optimiser ton trajet.</p>
      <p>Ouvre « Planificateur », saisis ton point de départ et tes adresses, puis règle l’heure de départ et le temps d’attente. Lance l’optimisation pour voir le trajet sur la carte et les heures d’arrivée estimées.</p>
      <p class="planner-announcement-note">Les estimations sont fournies sans trafic en direct.</p>
      <div class="planner-announcement-actions"><button type="button" data-dismiss>Compris</button><button type="button" data-open>Ouvrir le planificateur</button></div>`;
    function dismiss() {
      try { localStorage.setItem(key, '1'); } catch {}
      dialog.close();
    }
    dialog.querySelector('.planner-announcement-close').onclick = dismiss;
    dialog.querySelector('[data-dismiss]').onclick = dismiss;
    dialog.querySelector('[data-open]').onclick = () => {
      dismiss();
      const mobile = document.querySelector('[data-driver-nav="route"]');
      const desktop = document.querySelector('[data-driver-route-tab]');
      const target = mobile && mobile.getClientRects().length ? mobile : desktop;
      target?.click();
    };
    dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
    dialog.addEventListener('click', event => { if (event.target === dialog) dismiss(); });
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    document.body.append(dialog);
    dialog.showModal();
  }
  async function check() {
    if (checking) return;
    checking = true;
    try {
      const {data} = await db.auth.getSession();
      const user = data.session?.user;
      if (!user) return;
      const {data:profile,error} = await db.from('profiles').select('role,active').eq('id',user.id).maybeSingle();
      if (!error && profile?.active && profile.role === 'driver') show(user);
    } catch {} finally { checking = false; }
  }
  document.addEventListener('DOMContentLoaded', () => {
    void check();
    db.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') document.getElementById('driverPlannerAnnouncement')?.remove();
      if (session && event === 'SIGNED_IN') setTimeout(() => void check(), 0);
    });
  });
})();
