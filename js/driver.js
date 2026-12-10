document.addEventListener('DOMContentLoaded',async()=>{
  const db=window.tourneoSupabase; const alertBox=document.getElementById('driverAlert');
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const euros=value=>new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format((Number(value)||0)/100);
  const say=(text,bad=false)=>{alertBox.textContent=text;alertBox.hidden=false;alertBox.classList.toggle('is-error',bad);};
  const statusLabel=status=>({'pending':'À attribuer','assigned':'Attribuée','in_delivery':'En livraison','delivered':'Livrée','not_delivered':'Non livrée','cancelled':'Annulée'})[status]||status;
  if(!db)return say('Connexion Supabase indisponible.');
  const {data:sessionData}=await db.auth.getSession(); const user=sessionData.session?.user;
  if(!user)return location.replace('index.html');
  const {data:profile,error:profileError}=await db.from('profiles').select('full_name,role,active').eq('id',user.id).maybeSingle();
  if(profileError||!profile?.active||profile.role!=='driver'){await db.auth.signOut();return location.replace('index.html');}
  document.getElementById('driverName').textContent=profile.full_name||user.email;
  document.getElementById('driverLogout').addEventListener('click',async()=>{await db.auth.signOut();location.replace('index.html');});

  async function load(){
    const [{data:orders,error:ordersError},{data:tours,error:toursError}]=await Promise.all([
      db.from('orders').select('id,order_number,customer_name,address,expected_total,status,created_at,tour_id').eq('assigned_driver_id',user.id).order('created_at',{ascending:false}).limit(250),
      db.from('tours').select('id,status,created_at').eq('driver_id',user.id).in('status',['planned','in_progress']).order('created_at',{ascending:false}).limit(50)
    ]);
    if(ordersError||toursError){say('Les commandes ou tournées ne sont pas disponibles. Recharge ou contacte l’administrateur.',true);return;}
    const rows=orders||[],openTours=tours||[];document.getElementById('driverOrdersCount').textContent=rows.length;
    document.getElementById('driverOrders').innerHTML=rows.length?rows.map(o=>{
      let action='';
      if(o.status==='assigned')action=`<button class="primary-btn driver-action" data-action="in_delivery" data-id="${escape(o.id)}">Démarrer la livraison</button>`;
      if(o.status==='in_delivery')action=`<button class="primary-btn driver-action" data-action="delivered" data-id="${escape(o.id)}">Livrée</button><button class="secondary-btn driver-action" data-action="not_delivered" data-id="${escape(o.id)}">Non livrée</button>`;
      return `<tr><td>#${escape(o.order_number)} · ${escape(o.customer_name)}</td><td>${escape(o.address)}</td><td>${euros(o.expected_total)}</td><td><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span>${action?`<div class="driver-row-actions">${action}</div>`:''}</td></tr>`;
    }).join(''):'<tr><td colspan="4">Aucune commande attribuée pour le moment.</td></tr>';
    document.getElementById('driverTours').innerHTML=openTours.length?openTours.map(t=>`<div class="driver-tour-row"><span><strong>${t.status==='in_progress'?'Tournée en cours':'Tournée prévue'}</strong><small>${new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium',timeStyle:'short'}).format(new Date(t.created_at))}</small></span>${t.status==='planned'?`<button class="primary-btn start-tour" data-id="${escape(t.id)}">Démarrer</button>`:'<span class="is-active">Active</span>'}</div>`).join(''):'<p class="empty-state">Aucune tournée ouverte.</p>';
    const currentTour=openTours.find(t=>t.status==='in_progress')||openTours.find(t=>t.status==='planned');
    const closureForm=document.getElementById('closureForm');closureForm.hidden=!currentTour;closureForm.dataset.tourId=currentTour?.id||'';
    const {data:stock,error:stockError}=await db.from('stock_balances').select('id,quantity_on_hand,quantity_reserved,products(name,unit)').eq('driver_id',user.id).order('updated_at',{ascending:false}).limit(300);
    if(stockError){document.getElementById('driverStock').innerHTML='<tr><td colspan="4">Stock indisponible.</td></tr>';document.getElementById('driverStockCount').textContent='—';return;}
    document.getElementById('driverStockCount').textContent=stock.length;
    document.getElementById('driverStock').innerHTML=stock.length?stock.map(s=>`<tr><td>${escape(s.products?.name||'Produit')} · ${escape(s.products?.unit||'')}</td><td>${escape(s.quantity_on_hand)}</td><td>${escape(s.quantity_reserved)}</td><td>${escape(Number(s.quantity_on_hand)-Number(s.quantity_reserved))}</td></tr>`).join(''):'<tr><td colspan="4">Aucun stock attribué.</td></tr>';
  }
  document.getElementById('refreshDriver').addEventListener('click',load);
  document.getElementById('driverTours').addEventListener('click',async event=>{
    const button=event.target.closest('.start-tour');if(!button)return;
    const {error}=await db.rpc('start_tour',{p_tour_id:button.dataset.id});
    if(error){console.error(error);return say('Impossible de démarrer. Vérifie que la migration des fonctions métier est installée.',true);}
    say('Tournée démarrée.');await load();
  });
  document.getElementById('driverOrders').addEventListener('click',async event=>{
    const button=event.target.closest('.driver-action');if(!button)return;
    const status=button.dataset.action;let amount=null,reason='';
    if(status==='delivered'){const text=prompt('Montant réellement encaissé (€) :');if(text===null)return;amount=Number(text.replace(',','.'));if(!Number.isFinite(amount)||amount<0)return say('Saisis un montant encaissé valide.',true);}
    if(status==='not_delivered'){reason=prompt('Motif de la non-livraison :');if(!reason?.trim())return say('Le motif est obligatoire.',true);}
    const {error}=await db.rpc('record_order_outcome',{p_order_id:button.dataset.id,p_status:status,p_collected_amount:amount,p_reason:reason,p_action_id:crypto.randomUUID()});
    if(error){console.error(error);return say('Action refusée : vérifie la connexion et la migration des fonctions métier.',true);}
    say(status==='delivered'?'Livraison confirmée et stock mis à jour.':status==='not_delivered'?'Échec enregistré, réservation libérée.':'Livraison démarrée.');await load();
  });
  document.getElementById('closureForm').addEventListener('submit',async event=>{
    event.preventDefault();const form=event.currentTarget;const value=Number(new FormData(form).get('actual_cash'));
    if(!Number.isFinite(value)||value<0)return say('Saisis le montant réel remis.',true);
    const note=new FormData(form).get('driver_note')||'';
    const {error}=await db.rpc('submit_tour_closure',{p_tour_id:form.dataset.tourId,p_actual_cash:value,p_note:note});
    if(error){console.error(error);return say(error.message?.includes('unfinished_tour_orders')?'Termine ou déclare non livrées toutes les commandes avant la clôture.':'Clôture non envoyée. Vérifie le montant et la migration des fonctions métier.',true);}
    say('Clôture envoyée à l’administrateur pour vérification.');await load();
  });
  await load();
  db.channel(`tourneo-driver-${user.id}`).on('postgres_changes',{event:'*',schema:'public',table:'orders',filter:`assigned_driver_id=eq.${user.id}`},load)
    .on('postgres_changes',{event:'*',schema:'public',table:'stock_balances',filter:`driver_id=eq.${user.id}`},load)
    .on('postgres_changes',{event:'*',schema:'public',table:'tours',filter:`driver_id=eq.${user.id}`},load).subscribe();
});
