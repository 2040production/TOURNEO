document.addEventListener('DOMContentLoaded', async () => {
  const db = window.tourneoSupabase;
  const $ = id => document.getElementById(id);
  const alertBox = $('driverAlert');
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = value => new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format(Number(value)||0);
  const dt = value => value ? new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value)) : '—';
  const say = (message,bad=false) => { alertBox.textContent=message; alertBox.hidden=false; alertBox.classList.toggle('is-error',bad); };
  const fullName = p => [p?.first_name,p?.last_name].filter(Boolean).join(' ').trim() || p?.pseudo || 'Livreur';
  const statusLabel = s => ({assigned:'Affectée',in_progress:'En cours',delivered:'Livrée',problem:'Problème',removed:'Retirée',draft:'Brouillon',completed:'Terminée',cancelled:'Annulée'})[s] || s;
  if (!db) return say('Connexion Supabase indisponible.',true);
  const {data:sessionData} = await db.auth.getSession();
  const user = sessionData.session?.user;
  if (!user) return location.replace('index.html');
  const [{data:profile,error:profileError},{data:members,error:membersError}] = await Promise.all([
    db.from('profiles').select('id,pseudo,first_name,last_name').eq('id',user.id).maybeSingle(),
    db.from('shop_members').select('shop_id,role,is_active').eq('user_id',user.id).eq('is_active',true).eq('role','driver')
  ]);
  if(profileError||membersError||!profile||!members?.length){await db.auth.signOut();return location.replace('index.html');}
  if(members.length!==1){say('Ce compte livreur est rattaché à plusieurs boutiques. Contacte l’administration.',true);return;}
  const shopId=members[0].shop_id;
  $('driverName').textContent=fullName(profile);
  $('driverLogout').addEventListener('click',async()=>{await db.auth.signOut();location.replace('index.html');});
  let routes=[],stops=[],ordersById=new Map(),productsById=new Map();
  const addressText = value => {
    if (!value) return 'Adresse non renseignée';
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.filter(Boolean).join(', ');
    if (typeof value === 'object') {
      const nested = value.address && typeof value.address === 'object' ? addressText(value.address) : value.address;
      return [value.label,value.formatted_address,nested,value.street,value.postal_code,value.city,value.address_line1].filter(Boolean).join(', ') || JSON.stringify(value);
    }
    return String(value);
  };
  async function load() {
    const [routeRes,stockRes,cashRes,closureRes,productRes,balanceRes] = await Promise.all([
      db.from('delivery_routes').select('id,status,start_point,departure_at,started_at,completed_at,created_at').eq('shop_id',shopId).eq('driver_id',user.id).order('created_at',{ascending:false}).limit(30),
      db.from('driver_stock_balances').select('product_id,quantity_on_hand,quantity_reserved').eq('shop_id',shopId).eq('driver_id',user.id).order('updated_at',{ascending:false}),
      db.from('driver_cash_entries').select('id,route_id,entry_type,amount,note,created_at').eq('shop_id',shopId).eq('driver_id',user.id).order('created_at',{ascending:false}).limit(100),
      db.from('driver_cash_closures').select('id,route_id,expected_cash,actual_cash,variance,status,driver_note,reviewer_note,submitted_at').eq('shop_id',shopId).eq('driver_id',user.id).order('submitted_at',{ascending:false}).limit(50),
      db.from('products').select('id,name').eq('shop_id',shopId),
      db.rpc('get_driver_cash_balance',{p_shop_id:shopId,p_driver_id:user.id})
    ]);
    for(const r of [routeRes,stockRes,cashRes,closureRes,productRes,balanceRes]) if(r.error) throw r.error;
    routes=routeRes.data||[]; productsById=new Map((productRes.data||[]).map(p=>[p.id,p]));
    const routeIds=routes.map(r=>r.id);
    stops=[]; ordersById=new Map();
    if(routeIds.length){
      const {data:stopData,error:stopError}=await db.from('delivery_stops').select('id,route_id,order_id,stop_order,status,address_snapshot,delivery_note,problem_note,delivered_at').in('route_id',routeIds).order('stop_order');
      if(stopError)throw stopError;
      stops=stopData||[];
      const orderIds=[...new Set(stops.map(s=>s.order_id))];
      if(orderIds.length){const {data:orderData,error:orderError}=await db.from('orders').select('id,order_number,customer_name,customer_phone,total,delivery_address,notes,payment_status').in('id',orderIds);if(orderError)throw orderError;ordersById=new Map((orderData||[]).map(o=>[o.id,o]));}
    }
    const activeRoutes=routes.filter(r=>['assigned','in_progress'].includes(r.status));
    const outstanding=stops.filter(s=>['assigned','in_progress'].includes(s.status)).length;
    $('driverOrdersCount').textContent=String(outstanding);
    $('driverTours').innerHTML=routes.length?routes.map(r=>{
      const count=stops.filter(s=>s.route_id===r.id).length;
      const done=stops.filter(s=>s.route_id===r.id&&['delivered','problem','removed'].includes(s.status)).length;
      const action=r.status==='assigned'?`<button class="primary-btn start-route" data-route="${esc(r.id)}">Démarrer la tournée</button>`:r.status==='in_progress'?`<button class="secondary-btn finish-route" data-route="${esc(r.id)}" ${done!==count?'disabled':''}>Terminer la tournée</button>`:'';
      return `<div class="driver-tour-row"><span><strong>Tournée · ${statusLabel(r.status)}</strong><small>${dt(r.created_at)} · ${done}/${count} arrêts traités</small></span>${action||''}</div>`;
    }).join(''):'<p class="empty-state">Aucune tournée affectée.</p>';
    $('driverOrders').innerHTML=stops.length?stops.map(s=>{
      const o=ordersById.get(s.order_id)||{};
      const address=addressText(s.address_snapshot)||addressText(o.delivery_address);
      let actions='';
      if(s.status==='in_progress') actions=`<button class="primary-btn deliver-stop" data-route="${esc(s.route_id)}" data-stop="${esc(s.id)}">Confirmer la livraison</button><button class="secondary-btn problem-stop" data-route="${esc(s.route_id)}" data-stop="${esc(s.id)}">Signaler un problème</button>`;
      else if(s.status==='assigned') actions='<small>En attente de l’arrêt précédent.</small>';
      const note=s.problem_note?`<small class="driver-stop-note">Motif : ${esc(s.problem_note)}</small>`:'';
      return `<article class="driver-stop-card"><div class="driver-stop-top"><strong>Arrêt ${Number(s.stop_order)+1} · #${esc(o.order_number||'—')}</strong><span class="order-status">${statusLabel(s.status)}</span></div><p><strong>${esc(o.customer_name||'Client')}</strong>${o.customer_phone?` · ${esc(o.customer_phone)}`:''}</p><p>${esc(address)}</p><p>Montant commande : <strong>${money(o.total)}</strong></p>${s.delivery_note?`<p>Instruction : ${esc(s.delivery_note)}</p>`:''}${note}<div class="driver-row-actions">${actions}</div></article>`;
    }).join(''):'<p class="empty-state">Aucun arrêt dans tes tournées récentes.</p>';
    const stock=stockRes.data||[];
    $('driverStockCount').textContent=String(stock.length);
    $('driverStock').innerHTML=stock.length?stock.map(s=>{const p=productsById.get(s.product_id);return `<tr><td>${esc(p?.name||'Produit')}</td><td>${Number(s.quantity_on_hand).toLocaleString('fr-FR')}</td><td>${Number(s.quantity_reserved).toLocaleString('fr-FR')}</td><td>${(Number(s.quantity_on_hand)-Number(s.quantity_reserved)).toLocaleString('fr-FR')}</td></tr>`;}).join(''):'<tr><td colspan="4">Aucun stock confié pour le moment.</td></tr>';
    const cash=cashRes.data||[];$('driverCashBalance').textContent=money(balanceRes.data);
    const labels={collection:'Encaissement',remittance:'Remise',expense:'Dépense',adjustment:'Ajustement',refund:'Remboursement'};
    $('driverCashEntries').innerHTML=cash.length?cash.map(e=>`<tr><td>${dt(e.created_at)}</td><td>${labels[e.entry_type]||esc(e.entry_type)}</td><td>${money(e.amount)}</td><td>${esc(e.note||'—')}</td></tr>`).join(''):'<tr><td colspan="4">Aucun mouvement enregistré.</td></tr>';
    const closures=closureRes.data||[];
    $('driverClosures').innerHTML=closures.length?closures.map(c=>`<tr><td>${dt(c.submitted_at)}</td><td>${money(c.expected_cash)}</td><td>${money(c.actual_cash)}</td><td>${money(c.variance)}</td><td>${esc(c.status)}</td><td>${esc(c.reviewer_note||c.driver_note||'—')}</td></tr>`).join(''):'<tr><td colspan="6">Aucune clôture transmise.</td></tr>';
    const closable=routes.find(r=>r.status==='completed'&&(!closures.some(c=>c.route_id===r.id)||closures.some(c=>c.route_id===r.id&&c.status==='rejected')));
    $('driverClosurePanel').hidden=!closable;
    $('closureForm').dataset.routeId=closable?.id||'';
  }
  $('refreshDriver').addEventListener('click',()=>load().catch(e=>{console.error(e);say('Actualisation impossible. Vérifie la connexion Supabase.',true);}));
  $('driverTours').addEventListener('click',async event=>{
    const start=event.target.closest('.start-route'),finish=event.target.closest('.finish-route');
    if(start){const {error}=await db.rpc('perform_delivery_action',{p_action:'start',p_route_id:start.dataset.route});if(error){console.error(error);return say(error.message||'Impossible de démarrer la tournée.',true);}say('Tournée démarrée.');await load();}
    if(finish){if(!confirm('Terminer cette tournée ?'))return;const {error}=await db.rpc('perform_delivery_action',{p_action:'finish',p_route_id:finish.dataset.route});if(error){console.error(error);return say(error.message||'Impossible de terminer la tournée.',true);}say('Tournée terminée. Tu peux maintenant transmettre la clôture.');await load();}
  });
  $('driverOrders').addEventListener('click',async event=>{
    const deliver=event.target.closest('.deliver-stop'),problem=event.target.closest('.problem-stop');
    if(deliver){const raw=prompt('Montant réellement encaissé en euros :');if(raw===null)return;const amount=Number(raw.replace(',','.'));if(!Number.isFinite(amount)||amount<0)return say('Montant encaissé invalide.',true);const note=prompt('Note facultative :','')||'';const {error}=await db.rpc('complete_driver_delivery',{p_route_id:deliver.dataset.route,p_stop_id:deliver.dataset.stop,p_collected_amount:amount,p_note:note});if(error){console.error(error);return say(error.message||'Livraison non confirmée. Aucun encaissement n’a été enregistré.',true);}say('Livraison confirmée et encaissement enregistré.');await load();}
    if(problem){const note=prompt('Explique le problème de livraison :');if(!note?.trim())return say('Le motif est obligatoire.',true);const {error}=await db.rpc('perform_delivery_action',{p_action:'problem',p_route_id:problem.dataset.route,p_stop_id:problem.dataset.stop,p_note:note.trim()});if(error){console.error(error);return say(error.message||'Impossible d’enregistrer le problème.',true);}say('Problème de livraison enregistré.');await load();}
  });
  $('closureForm').addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget;const actual=Number(new FormData(form).get('actual_cash'));if(!Number.isFinite(actual)||actual<0)return say('Montant remis invalide.',true);const note=new FormData(form).get('driver_note')||'';const {error}=await db.rpc('submit_driver_cash_closure',{p_route_id:form.dataset.routeId,p_actual_cash:actual,p_note:note});if(error){console.error(error);return say(error.message||'Clôture non envoyée.',true);}say('Clôture envoyée à l’administration.');form.reset();await load();});
  try { await load(); } catch(e) { console.error(e); say('Chargement incomplet. Vérifie que la migration de gestion des livreurs est installée.',true); }
  db.channel(`tourneo-driver-${user.id}-${shopId}`)
    .on('postgres_changes',{event:'*',schema:'public',table:'delivery_routes',filter:`driver_id=eq.${user.id}`},()=>load().catch(console.error))
    .on('postgres_changes',{event:'*',schema:'public',table:'delivery_stops'},()=>load().catch(console.error))
    .on('postgres_changes',{event:'*',schema:'public',table:'driver_stock_balances',filter:`driver_id=eq.${user.id}`},()=>load().catch(console.error))
    .on('postgres_changes',{event:'*',schema:'public',table:'driver_cash_entries',filter:`driver_id=eq.${user.id}`},()=>load().catch(console.error))
    .on('postgres_changes',{event:'*',schema:'public',table:'driver_cash_closures',filter:`driver_id=eq.${user.id}`},()=>load().catch(console.error)).subscribe();
});
