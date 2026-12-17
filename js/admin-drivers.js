document.addEventListener('DOMContentLoaded', async () => {
  const db = window.tourneoSupabase;
  const alertBox = document.getElementById('driverAdminAlert');
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = value => new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format(Number(value)||0);
  const dt = value => value ? new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value)) : '—';
  const nameOf = p => [p?.first_name,p?.last_name].filter(Boolean).join(' ').trim() || p?.pseudo || 'Livreur';
  const say = (message,bad=false) => window.tourneoFeedback.show(alertBox,message,bad);
  if (!db) return say('Supabase indisponible.',true);
  const {data:sessionData} = await db.auth.getSession();
  const user = sessionData.session?.user;
  if (!user) return location.replace('index.html');
  const {data:profile,error:profileError} = await db.from('profiles').select('id,pseudo,first_name,last_name').eq('id',user.id).maybeSingle();
  if(profileError) return say('Vérification du compte indisponible. Réessaie.',true);
  if (profileError || !profile) { await window.tourneoPush?.disable().catch(()=>{});await db.auth.signOut(); return location.replace('index.html'); }
  const {data:adminMemberships,error:membershipError} = await db.from('shop_members').select('shop_id,role,is_active').eq('user_id',user.id).eq('is_active',true).in('role',['owner','admin','manager']);
  if(membershipError) return say('Vérification des droits indisponible. Réessaie.',true);
  if (membershipError || !adminMemberships?.length) { await window.tourneoPush?.disable().catch(()=>{});await db.auth.signOut(); return location.replace('index.html'); }
  if (adminMemberships.length !== 1) return say('Ce compte possède plusieurs boutiques. La sélection multi-boutique doit être configurée avant de gérer les livreurs.',true);
  const shopId = adminMemberships[0].shop_id;
  $('adminDriverName').textContent = nameOf(profile);
  $('adminDriverLogout').addEventListener('click',async()=>{await window.tourneoPush?.disable().catch(()=>{});await db.auth.signOut();location.replace('index.html');});
  let drivers = [], products = [], selectedDriver = null;

  async function loadDrivers() {
    const {data:members,error} = await db.from('shop_members').select('id,user_id,is_active,role').eq('shop_id',shopId).eq('role','driver').order('created_at',{ascending:false});
    if (error) throw error;
    const ids = (members||[]).map(m=>m.user_id);
    let profileMap = new Map();
    if (ids.length) {
      const {data:profiles,error:profilesError} = await db.from('profiles').select('id,pseudo,first_name,last_name').in('id',ids);
      if (profilesError) throw profilesError;
      profileMap = new Map((profiles||[]).map(p=>[p.id,p]));
    }
    drivers = (members||[]).map(m=>({...m,profile:profileMap.get(m.user_id)||{}}));
    $('driverAdminCount').textContent = `${drivers.filter(d=>d.is_active).length} actif(s) · ${drivers.length} au total`;
    $('managedDrivers').innerHTML = drivers.length ? drivers.map(d=>`<li><span><strong>${esc(nameOf(d.profile))}</strong><small>@${esc(d.profile.pseudo||'pseudo manquant')}</small></span><span class="driver-list-right"><i class="${d.is_active?'is-active':'is-inactive'}">${d.is_active?'Actif':'Inactif'}</i><button type="button" class="text-btn" data-open-driver="${esc(d.user_id)}">Ouvrir la fiche</button></span></li>`).join('') : '<li>Aucun livreur rattaché à cette boutique.</li>';
    $('routeDriverSelect').innerHTML = drivers.filter(d=>d.is_active).map(d=>`<option value="${esc(d.user_id)}">${esc(nameOf(d.profile))}</option>`).join('') || '<option value="">Aucun livreur actif</option>';
    await loadAssignableOrders();
    await loadProducts();
  }
  async function loadAssignableOrders() {
    const {data:orders,error} = await db.from('orders').select('id,order_number,customer_name,total,status').eq('shop_id',shopId).not('status','in','(completed,cancelled)').order('created_at',{ascending:false}).limit(150);
    if(error) throw error;
    const {data:existingStops,error:stopsError} = await db.from('delivery_stops').select('order_id,status').in('status',['assigned','in_progress','problem']);
    if(stopsError) throw stopsError;
    const assigned = new Set((existingStops||[]).map(s=>s.order_id));
    const available=(orders||[]).filter(o=>!assigned.has(o.id));
    $('routeOrdersSelect').innerHTML=available.map(o=>`<option value="${esc(o.id)}">#${esc(o.order_number)} · ${esc(o.customer_name)} · ${money(o.total)}</option>`).join('') || '<option value="">Aucune commande disponible</option>';
  }
  async function loadProducts() {
    const {data,error} = await db.from('products').select('id,name,price,status').eq('shop_id',shopId).order('name');
    if (error) throw error;
    products = data||[];
    $('managedStockProduct').innerHTML = products.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('') || '<option value="">Aucun produit</option>';
  }
  async function loadDetail(driverId) {
    const d = drivers.find(x=>x.user_id===driverId);
    if (!d) return say('Livreur introuvable dans cette boutique.',true);
    selectedDriver = d;
    $('managedDriverDetail').hidden = false;
    $('managedDriverName').textContent = nameOf(d.profile);
    $('managedDriverMeta').textContent = `@${d.profile.pseudo||'—'} · ${d.is_active?'Actif':'Inactif'}`;
    $('toggleManagedDriver').textContent = d.is_active ? 'Désactiver le compte dans cette boutique' : 'Réactiver le compte dans cette boutique';
    const [stockRes,stockMovesRes,cashRes,closureRes,routeRes,balanceRes] = await Promise.all([
      db.from('driver_stock_balances').select('product_id,quantity_on_hand,quantity_reserved').eq('shop_id',shopId).eq('driver_id',driverId).order('updated_at',{ascending:false}),
      db.from('driver_stock_movements').select('product_id,movement_type,quantity,note,created_at').eq('shop_id',shopId).eq('driver_id',driverId).order('created_at',{ascending:false}).limit(100),
      db.from('driver_cash_entries').select('id,route_id,entry_type,amount,note,created_at').eq('shop_id',shopId).eq('driver_id',driverId).order('created_at',{ascending:false}).limit(100),
      db.from('driver_cash_closures').select('id,route_id,expected_cash,actual_cash,variance,status,driver_note,submitted_at').eq('shop_id',shopId).eq('driver_id',driverId).order('submitted_at',{ascending:false}).limit(50),
      db.from('delivery_routes').select('id,status,created_at').eq('shop_id',shopId).eq('driver_id',driverId).order('created_at',{ascending:false}).limit(30),
      db.rpc('get_driver_cash_balance',{p_shop_id:shopId,p_driver_id:driverId}),
    ]);
    for (const r of [stockRes,stockMovesRes,cashRes,closureRes,routeRes,balanceRes]) if (r.error) throw r.error;
    const productMap = new Map(products.map(p=>[p.id,p]));
    const stock = stockRes.data||[], cash = cashRes.data||[], closures=closureRes.data||[], routes=routeRes.data||[];
    $('managedStock').innerHTML = stock.length ? stock.map(s=>{const p=productMap.get(s.product_id);return `<tr><td>${esc(p?.name||'Produit')}</td><td>${Number(s.quantity_on_hand).toLocaleString('fr-FR')}</td><td>${Number(s.quantity_reserved).toLocaleString('fr-FR')}</td><td>${(Number(s.quantity_on_hand)-Number(s.quantity_reserved)).toLocaleString('fr-FR')}</td></tr>`;}).join('') : '<tr><td colspan="4">Aucun stock confié.</td></tr>';
    const movementLabels={transfer_in:'Transfert reçu',return_to_shop:'Retour boutique',adjustment:'Ajustement'};
    $('managedStockMovements').innerHTML=(stockMovesRes.data||[]).length?stockMovesRes.data.map(m=>`<tr><td>${dt(m.created_at)}</td><td>${esc(productMap.get(m.product_id)?.name||'Produit')}</td><td>${movementLabels[m.movement_type]||esc(m.movement_type)}</td><td>${Number(m.quantity).toLocaleString('fr-FR')}</td><td>${esc(m.note||'—')}</td></tr>`).join(''):'<tr><td colspan="5">Aucun mouvement de stock.</td></tr>';
    $('managedCashBalance').textContent = money(balanceRes.data);
    const routeIds=routes.map(r=>r.id);
    let deliveredCount=0;
    if(routeIds.length){const {count,error:countError}=await db.from('delivery_stops').select('id',{count:'exact',head:true}).in('route_id',routeIds).eq('status','delivered');if(countError)throw countError;deliveredCount=count||0;}
    $('managedDeliveredCount').textContent = String(deliveredCount);
    $('managedClosureCount').textContent = String(closures.filter(c=>c.status==='submitted').length);
    const labels={collection:'Encaissement',remittance:'Remise',expense:'Dépense',adjustment:'Ajustement',refund:'Remboursement'};
    $('managedCashEntries').innerHTML = cash.length ? cash.map(e=>`<tr><td>${dt(e.created_at)}</td><td>${labels[e.entry_type]||esc(e.entry_type)}</td><td>${money(e.amount)}</td><td>${esc(e.note||'—')}</td></tr>`).join('') : '<tr><td colspan="4">Aucun mouvement financier.</td></tr>';
    $('managedClosures').innerHTML = closures.length ? closures.map(c=>`<tr><td>${dt(c.submitted_at)}</td><td>${esc(c.route_id.slice(0,8))}</td><td>${money(c.expected_cash)}</td><td>${money(c.actual_cash)}</td><td>${money(c.variance)}</td><td>${esc(c.status)}</td><td>${c.status==='submitted'?`<button class="text-btn" data-review-closure="${esc(c.id)}" data-approve="true">Valider</button> <button class="text-btn admin-cancel" data-review-closure="${esc(c.id)}" data-approve="false">Renvoyer</button>`:'—'}</td></tr>`).join('') : '<tr><td colspan="7">Aucune clôture.</td></tr>';
    $('managedCashRoute').innerHTML = '<option value="">Mouvement global (sans tournée)</option>' + routes.map(r=>`<option value="${esc(r.id)}">${dt(r.created_at)} · ${esc(r.status)}</option>`).join('');
    const stops = await Promise.all(routes.map(async route=>{
      const {count,error} = await db.from('delivery_stops').select('id',{count:'exact',head:true}).eq('route_id',route.id);
      return {route,count:count||0,error};
    }));
    $('managedRoutes').innerHTML = routes.length ? stops.map(({route,count})=>`<tr><td>${dt(route.created_at)}</td><td>${esc(route.status)}</td><td>${count}</td></tr>`).join('') : '<tr><td colspan="3">Aucune tournée.</td></tr>';
  }
  async function manage(payload) {
    const {data,error} = await db.functions.invoke('admin-manage-driver',{body:{...payload,shop_id:shopId}});
    if (error) { console.error(error); let message='Opération refusée par le serveur.'; try { const body=await error.context?.json?.(); if(body?.error==='admin_required')message='Droits insuffisants.'; else if(body?.error==='invalid_password')message='Le mot de passe doit contenir 10 à 72 caractères.'; else if(body?.detail)message=body.detail; } catch {} say(message,true); return false; }
    return Boolean(data?.success);
  }

  $('createDeliveryRouteForm').addEventListener('submit',async event=>{
    event.preventDefault(); const form=event.currentTarget; const v=Object.fromEntries(new FormData(form));
    const orderIds=[...$('routeOrdersSelect').selectedOptions].map(o=>o.value).filter(Boolean);
    if(!orderIds.length)return say('Sélectionne au moins une commande.',true);
    const startPoint=String(v.start_point||'').trim();if(!startPoint)return say('Indique le point de départ.',true);
    const departureAt=v.departure_at?new Date(v.departure_at).toISOString():new Date().toISOString();
    const button=form.querySelector('button[type="submit"]');button.disabled=true;
    const {data,error}=await db.rpc('admin_create_and_publish_delivery_route',{p_shop_id:shopId,p_driver_id:v.driver_id,p_start_point:{label:startPoint},p_return_to_start:form.elements.return_to_start.checked,p_departure_at:departureAt,p_order_ids:orderIds});
    button.disabled=false;
    if(error){console.error(error);return say(error.message||'La tournée n’a pas pu être créée. Vérifie les commandes et le livreur.',true);}
    say(`Tournée créée et affectée (${orderIds.length} commande(s)).`);form.reset();form.elements.return_to_start.checked=true;await loadAssignableOrders();await loadDrivers();
  });
  $('driverCreateForm').addEventListener('submit',async event=>{
    event.preventDefault(); const form=event.currentTarget, values=Object.fromEntries(new FormData(form));
    const payload={username:String(values.username||'').trim().toLowerCase(),full_name:String(values.full_name||'').trim(),password:String(values.password||''),shop_id:shopId};
    if(!/^[a-z0-9._-]{3,30}$/.test(payload.username))return say('Pseudo invalide : 3 à 30 caractères, lettres, chiffres, point, tiret ou underscore.',true);
    if(payload.password.length<10||payload.password.length>72)return say('Mot de passe : 10 à 72 caractères.',true);
    const button=form.querySelector('button[type="submit"]');button.disabled=true;
    const {data,error}=await db.functions.invoke('admin-create-driver',{body:payload});
    button.disabled=false;
    if(error){console.error(error);let msg='Création impossible. Vérifie le déploiement de la fonction et les droits de la boutique.';try{const b=await error.context?.json?.();if(b?.error==='username_exists')msg='Ce pseudo est déjà utilisé.';else if(b?.error==='admin_required')msg='Tu ne peux pas créer de livreur dans cette boutique.';else if(b?.detail)msg=b.detail;}catch{}return say(msg,true);}
    form.reset();say(`Compte @${data.username} créé et rattaché à la boutique.`);await loadDrivers();
  });
  $('managedDrivers').addEventListener('click',async event=>{const b=event.target.closest('[data-open-driver]');if(!b)return;try{await loadDetail(b.dataset.openDriver);}catch(e){console.error(e);say('Impossible de charger la fiche du livreur. Vérifie la migration et les droits RLS.',true);}});
  $('closeManagedDriver').addEventListener('click',()=>$('managedDriverDetail').hidden=true);
  $('renameManagedDriver').addEventListener('click',async()=>{if(!selectedDriver)return;const current=nameOf(selectedDriver.profile);const value=prompt('Nom affiché :',current);if(value===null||!value.trim())return;if(await manage({action:'update_name',driver_id:selectedDriver.user_id,full_name:value.trim()})){say('Nom modifié.');await loadDrivers();await loadDetail(selectedDriver.user_id);}});
  $('passwordManagedDriver').addEventListener('click',async()=>{if(!selectedDriver)return;const value=prompt('Nouveau mot de passe (10 caractères minimum) :');if(value===null)return;if(value.length<10||value.length>72)return say('Mot de passe : 10 à 72 caractères.',true);if(await manage({action:'reset_password',driver_id:selectedDriver.user_id,password:value}))say('Mot de passe réinitialisé. Communique-le au livreur par un canal privé.');});
  $('toggleManagedDriver').addEventListener('click',async()=>{if(!selectedDriver)return;const active=!selectedDriver.is_active;if(!confirm(active?'Réactiver ce livreur dans la boutique ?':'Désactiver ce livreur dans la boutique ?'))return;if(await manage({action:'set_active',driver_id:selectedDriver.user_id,active})){say(active?'Livreur réactivé.':'Livreur désactivé.');await loadDrivers();await loadDetail(selectedDriver.user_id);}});
  $('driverStockTransferForm').addEventListener('submit',async event=>{event.preventDefault();if(!selectedDriver)return;const v=Object.fromEntries(new FormData(event.currentTarget));const rpc=v.operation==='in'?'admin_transfer_stock_to_driver':'admin_return_driver_stock';const {error}=await db.rpc(rpc,{p_shop_id:shopId,p_driver_id:selectedDriver.user_id,p_product_id:v.product_id,p_quantity:Number(v.quantity),p_note:v.note||''});if(error){console.error(error);return say(error.message?.includes('insufficient')?'Quantité disponible insuffisante.':'Mouvement refusé. Vérifie le stock boutique et les droits.',true);}event.currentTarget.reset();say('Mouvement de stock enregistré.');await loadDetail(selectedDriver.user_id);});
  $('managedClosures').addEventListener('click',async event=>{const b=event.target.closest('[data-review-closure]');if(!b)return;const note=prompt(b.dataset.approve==='true'?'Commentaire facultatif :':'Motif du renvoi :','')||'';const {error}=await db.rpc('admin_review_driver_cash_closure',{p_closure_id:b.dataset.reviewClosure,p_approved:b.dataset.approve==='true',p_note:note});if(error)return say('Impossible de traiter cette clôture.',true);say('Clôture mise à jour.');await loadDetail(selectedDriver.user_id);});
  $('driverCashEntryForm').addEventListener('submit',async event=>{event.preventDefault();if(!selectedDriver)return;const v=Object.fromEntries(new FormData(event.currentTarget));const {error}=await db.rpc('admin_add_driver_cash_entry',{p_shop_id:shopId,p_driver_id:selectedDriver.user_id,p_route_id:v.route_id||null,p_entry_type:v.entry_type,p_amount:Number(v.amount),p_note:v.note||''});if(error){console.error(error);return say('Mouvement de caisse refusé.',true);}event.currentTarget.reset();say('Mouvement de caisse enregistré.');await loadDetail(selectedDriver.user_id);});
  async function refresh(){try{await loadDrivers();if(selectedDriver)await loadDetail(selectedDriver.user_id);}catch(e){console.error(e);say('Chargement incomplet. Vérifie que la migration de gestion des livreurs est appliquée.',true);}}
  $('reloadDrivers').addEventListener('click',refresh);
  await refresh();
  db.channel(`tourneo-driver-admin-${shopId}`).on('postgres_changes',{event:'*',schema:'public',table:'shop_members',filter:`shop_id=eq.${shopId}`},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'driver_stock_balances',filter:`shop_id=eq.${shopId}`},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'driver_cash_entries',filter:`shop_id=eq.${shopId}`},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'driver_cash_closures',filter:`shop_id=eq.${shopId}`},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'delivery_routes',filter:`shop_id=eq.${shopId}`},refresh).subscribe();
});
