(() => {
  const home = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19.5z"/><path d="M9 21v-8h6v8"/></svg>';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clock = minutes => {
    const total = Math.round(minutes), day = Math.floor(total / 1440), m = ((total % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2,'0')} h ${String(m % 60).padStart(2,'0')}${day ? ` (+${day} j)` : ''}`;
  };
  const duration = seconds => { const m = Math.max(0, Math.round(seconds / 60)); return m >= 60 ? `${Math.floor(m/60)} h ${String(m%60).padStart(2,'0')}` : `${m} min`; };
  const distance = metres => (metres / 1000).toLocaleString('fr-FR',{maximumFractionDigits:1}) + ' km';
  window.mountRoutePlanner = host => {
    if (!host || host.dataset.routeMounted) return;
    host.dataset.routeMounted = 'true';
    host.innerHTML = `<div class="route-planner">
      <div class="route-intro"><span class="route-kicker">OUTIL ROUTIER</span><h2>Planificateur de tournée</h2><p>Prépare les étapes et estime les heures d’arrivée.</p></div>
      <div class="route-toolbar"><button type="button" data-prepare>Préparer la tournée</button><button type="button" class="route-add" data-add aria-label="Ajouter une adresse" hidden>+</button><button type="button" data-settings hidden>Réglages</button><button type="button" class="route-primary" data-run>Optimiser la tournée</button></div>
      <p class="route-help" aria-live="polite"></p>
      <p class="route-feedback" role="status" aria-live="polite"></p>
      <section class="route-map-panel"><div class="route-summary"><span>Distance <strong data-distance>—</strong></span><span>Durée avec attentes <strong data-duration>—</strong></span></div><div class="route-map" aria-label="Carte du trajet routier"></div><p class="route-credit">Trajet estimé sans trafic en direct · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a></p></section>
      <section class="route-list-panel"><h3>Adresses de la tournée</h3><p class="route-schedule"></p><ol class="route-legs"></ol><p class="route-empty">Aucune adresse pour le moment.</p></section>
      <dialog class="route-dialog" aria-label="Préparer la tournée"><div class="route-dialog-head"><h3 data-title>Préparer la tournée</h3><button type="button" data-close aria-label="Fermer">×</button></div>
        <form class="route-search"><label data-address-label>Adresse de départ<input type="text" autocomplete="off" maxlength="200" placeholder="Rue, ville"></label><div class="route-matches" aria-live="polite"></div><div class="route-confirm" hidden><p data-proposal></p><button type="button" data-accept>Valider cette adresse</button><button type="button" data-cancel>Annuler</button></div><button type="submit">Rechercher l’adresse</button></form>
        <div class="route-draft"></div><div class="route-settings"><label>Heure de départ<input type="time" data-time required></label><label>Attente par arrêt (min)<input type="number" data-wait min="0" max="1440" step="1" value="5"></label><label class="route-return"><input type="checkbox" data-return> Retour au départ</label></div>
        <button type="button" class="route-primary" data-optimize>Optimiser la tournée</button><button type="button" data-save-settings>Valider les réglages</button><p class="route-dialog-status" role="status" aria-live="polite"></p></dialog>
    </div>`;
    const root = host.querySelector('.route-planner'), $ = s => root.querySelector(s);
    const dialog = $('.route-dialog'), input = $('.route-search input'), matches = $('.route-matches');
    const feedback = $('.route-feedback'), status = $('.route-dialog-status');
    const now = new Date(); $('[data-time]').value = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    const endpoint = String(window.TOURNEO_CONFIG?.routingUrl || '').replace(/\/$/,'');

    let addedIndex = -1, stops = [], plan = null, editing = null, addOnly = false, busy = false, searchVersion = 0, timer, map, line, pins, proposal = null;
    async function request(path, data) {
      return window.TourneoPublicRoute(path, data);
    }
    async function legacyRequest(path, data) {
      if (!endpoint) throw new Error('Le serveur routier doit être configuré pour utiliser le calcul.');
      const url = new URL(endpoint);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) throw new Error('Une adresse HTTPS est nécessaire.');
      const {data: auth, error} = await window.tourneoSupabase.auth.getSession();
      if (error || !auth.session) throw new Error('Reconnecte-toi pour utiliser cet outil.');
      const response = await fetch(endpoint + path, {method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth.session.access_token},body:JSON.stringify(data),signal:AbortSignal.timeout(45000)});
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || 'Serveur routier indisponible.');
      return json;
    }
    function ensureMap() {
      if (!window.L) return false;
      if (!map) {
        map = L.map($('.route-map')).setView([48.39,-4.49],12);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(map);
      }
      map.invalidateSize(); return true;
    }
    function drawMap() {
      if (!ensureMap()) return;
      if (line) { line.remove(); line = null; }
      if (pins) pins.remove();
      pins = L.layerGroup().addTo(map);
      stops.forEach((s,i) => L.marker([s.lat,s.lon],{icon:L.divIcon({className:'route-marker'+(i===0?' route-marker-home':''),html:i===0?home:String(i),iconSize:[28,28]})}).addTo(pins).bindTooltip(esc(s.label)));
      if (plan?.geometry) line = L.geoJSON(plan.geometry,{style:{color:'#2388ff',weight:6,opacity:.95}}).addTo(map);
      if (line && line.getBounds().isValid()) map.fitBounds(line.getBounds().pad(.1));
      else if (stops.length) map.fitBounds(L.latLngBounds(stops.map(s=>[s.lat,s.lon])),{padding:[35,35],maxZoom:15});
    }
    function resetSearch() { clearTimeout(timer); ++searchVersion; input.value=''; matches.replaceChildren(); proposal=null; $('.route-confirm').hidden=true; editing=null; $('.route-search button').disabled=false; }
    function open(mode, index = null) {
      resetSearch(); editing=index; addOnly=mode==='add' || index!==null;
      $('[data-title]').textContent = index!==null ? 'Modifier l’adresse' : mode==='add' ? 'Ajouter une adresse' : stops.length ? 'Préparer la tournée' : 'Préparer la tournée';
      $('[data-address-label]').firstChild.textContent = !stops.length ? 'Adresse de départ' : 'Adresse de l’étape';
      if (mode==='settings') $('[data-title]').textContent='Réglages de la tournée';
      if (index!==null) input.value=stops[index].label;
      dialog.classList.toggle('route-add-only',addOnly);
      dialog.classList.toggle('route-settings-only',mode==='settings');
      renderDraft();
      status.textContent=''; if (!dialog.open) dialog.showModal();
      (mode==='settings' ? $('[data-time]') : input).focus();
    }
    function renderDraft() {
      const draft=$('.route-draft'); draft.replaceChildren();
      stops.forEach((s,i)=>{
        const row=document.createElement('div'); row.className='route-draft-row';
        const label=document.createElement('span'); label.textContent=(i===0?'Départ · ':`${i} · `)+s.label;
        const remove=document.createElement('button'); remove.type='button'; remove.textContent='×'; remove.setAttribute('aria-label','Retirer cette adresse');
        remove.onclick=()=>{stops.splice(i,1); plan=null; render(); renderDraft();}; row.append(label,remove); draft.append(row);
      });
      $('[data-optimize]').disabled=busy || stops.length<2;
      $('[data-run]').disabled=busy || stops.length<2;
      $('.route-help').textContent=stops.length<2?'Ajoute un point de départ et au moins une étape pour optimiser.':'Les étapes seront réordonnées à partir du point de départ.';
    }
    function schedule() {
      const time=$('[data-time]').value, wait=Math.max(0,Math.min(1440,Math.round(Number($('[data-wait]').value)||0)));
      if (!plan || !time) return [];
      const [h,m]=time.split(':').map(Number); let minute=h*60+m;
      return stops.map((s,i)=>{if(i) minute+=(plan.legs[i-1]?.duration||0)/60; const arrival=clock(minute); if(i) minute+=wait; return arrival;});
    }
    function renderList() {
      const list=$('.route-legs'); list.replaceChildren(); const times=schedule();
      stops.forEach((s,i)=>{
        const li=document.createElement('li');
        if(i===addedIndex) {
          li.classList.add('route-just-added');
          li.addEventListener('animationend',()=>li.classList.remove('route-just-added'),{once:true});
        }
        li.innerHTML=`<span class="route-pin ${i===0?'is-home':''}">${i===0?home:i}</span><div class="route-leg-text"><strong>${i===0?'Point de départ':`Étape ${i}`}</strong><span>${esc(s.label)}</span>${times[i]?`<small>${i===0?'Départ prévu':'Arrivée prévue'} · ${esc(times[i])}</small>`:''}</div>`;
        const edit=document.createElement('button'); edit.type='button'; edit.className='route-edit'; edit.textContent='Modifier'; edit.onclick=()=>open('edit',i); li.append(edit); list.append(li);
      });
      addedIndex=-1;
      $('.route-empty').hidden=stops.length>0;
      const wait=Math.max(0,Math.min(1440,Math.round(Number($('[data-wait]').value)||0)));
      const waits=Math.max(0,stops.length-1)*wait*60;
      $('[data-distance]').textContent=plan?distance(plan.distance):'—';
      $('[data-duration]').textContent=plan?duration(plan.duration+waits):'—';
      $('.route-schedule').textContent=plan?`Conduite ${duration(plan.duration)} · Attentes ${duration(waits)}`:'';
    }
    function render() {
      $('[data-prepare]').hidden=stops.length>0;
      $('[data-run]').hidden=stops.length<2;
      $('[data-run]').textContent=plan?'Réoptimiser la tournée':'Optimiser la tournée';
      $('[data-add]').hidden=!stops.length; $('[data-add]').disabled=stops.length>=25;
      $('[data-settings]').hidden=!stops.length;
      renderList(); drawMap(); renderDraft();
    }
    function choose(point) {
      if (stops.some((s,i)=>i!==editing && s.lat===point.lat && s.lon===point.lon)) {status.textContent='Cette adresse est déjà présente.';return;}
      const wasEditing=editing!==null;
      if (wasEditing) { stops[editing]=point; addedIndex=editing; }
      else if(stops.length<25) { stops.push(point); addedIndex=stops.length-1; }
      else { status.textContent='La limite de 25 adresses est atteinte.'; return; }
      plan=null; resetSearch(); render(); dialog.close();
      feedback.textContent=wasEditing?'Adresse modifiée.':stops.length===1?'Point de départ enregistré. Ajoute une étape avec +.':'Adresse ajoutée. Tu peux optimiser la tournée.';
    }
    async function search() {
      const query=input.value.trim(), version=++searchVersion;
      if(query.length<4) {status.textContent='Précise la rue et la ville.';return;}
      status.textContent='Recherche de l’adresse…';
      try {
        const data=await request('/search',{query}); if(version!==searchVersion || !dialog.open) return;
        matches.replaceChildren();
        for(const point of data.results||[]) {
          const b=document.createElement('button'); b.type='button'; b.textContent=point.label;
          b.onclick=()=>{
            const number=query.match(/^\s*(\d+[a-z]?)\s+/i);
            const found=String(point.label).match(/^\s*(\d+[a-z]?)\s*[, ]/i);
            if(number && (!found || number[1].toLowerCase()!==found[1].toLowerCase())) {
              proposal=point; $('[data-proposal]').textContent='Le numéro demandé est introuvable. Utiliser cette adresse proposée ? '+point.label;
              $('.route-confirm').hidden=false; matches.replaceChildren(); return;
            }
            choose(point);
          };
          matches.append(b);
        }
        status.textContent=matches.children.length?'Sélectionne la bonne adresse.':'Adresse introuvable. Précise la rue et la ville.';
      } catch(e) { if(version===searchVersion) status.textContent=e.message; }
    }
    input.addEventListener('input',()=>{clearTimeout(timer); ++searchVersion; matches.replaceChildren(); proposal=null; $('.route-confirm').hidden=true; if(input.value.trim().length>=4) timer=setTimeout(search,450);});
    $('[data-accept]').onclick=()=>{if(proposal){const selected=proposal; proposal=null; $('.route-confirm').hidden=true; choose(selected);}};
    $('[data-cancel]').onclick=()=>{proposal=null; $('.route-confirm').hidden=true; input.focus();};
    $('.route-search').onsubmit=e=>{e.preventDefault();clearTimeout(timer);void search();};
    $('[data-close]').onclick=()=>dialog.close();
    dialog.addEventListener('click',e=>{if(e.target===dialog) dialog.close();});
    dialog.addEventListener('close',()=>resetSearch());
    $('[data-add]').onclick=()=>open('add');
    $('[data-settings]').onclick=()=>open('settings');
    async function optimize() {
      if(busy || stops.length<2) return;
      busy=true; $('[data-prepare]').disabled=true; $('[data-run]').disabled=true; $('[data-optimize]').disabled=true; status.textContent=feedback.textContent='Calcul du trajet…';
      try {
        const roundtrip=$('[data-return]').checked;
        // The routing API keeps the departure first. Add the return leg only after ordering.
        const result=await request('/plan',{points:stops,optimize:true});
        const ordered=result.order.map(i=>stops[i]);
        let final=result;
        if(roundtrip) {
          if(ordered.length>=25) throw new Error('Le retour nécessite une place libre parmi les 25 points.');
          final=await request('/plan',{points:[...ordered,ordered[0]],optimize:false});
        }
        stops=ordered; plan=final; render(); feedback.textContent='Trajet calculé.'; status.textContent='Trajet calculé.'; if(dialog.open) dialog.close();
      } catch(e) { feedback.textContent=status.textContent=e.message; }
      finally {busy=false; $('[data-prepare]').disabled=false; renderDraft();}
    }
    $('[data-prepare]').onclick=()=>open('prepare');
    $('[data-run]').onclick=()=>void optimize();
    $('[data-optimize]').onclick=()=>void optimize();
    $('[data-save-settings]').onclick=()=>{dialog.close(); renderList(); feedback.textContent='Réglages enregistrés.';};
    $('[data-time]').onchange=renderList; $('[data-wait]').onchange=renderList;
    $('[data-return]').onchange=()=>{if(plan){plan=null;render();status.textContent='Réoptimise pour appliquer le retour.';}};
    if(window.ResizeObserver) new ResizeObserver(()=>{if(map && $('.route-map').clientWidth) map.invalidateSize(); else if($('.route-map').clientWidth) drawMap();}).observe($('.route-map'));
    render();
  };
  document.addEventListener('DOMContentLoaded',()=>document.querySelectorAll('[data-route-planner]').forEach(window.mountRoutePlanner));
})();
