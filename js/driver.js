document.addEventListener('DOMContentLoaded',async()=>{
  const db=window.tourneoSupabase; const alertBox=document.getElementById('driverAlert');
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const euros=value=>new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format((Number(value)||0)/100);
  const say=(text,bad=false)=>{alertBox.textContent=text;alertBox.hidden=false;alertBox.classList.toggle('is-error',bad);};
  const statusLabel=status=>({'pending':'À attribuer','assigned':'Attribuée','in_delivery':'En livraison','delivered':'Livrée','not_delivered':'Non livrée','cancelled':'Annulée'})[status]||status;
  const date=value=>new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value));
  if(!db)return say('Connexion Supabase indisponible.');
  const {data:sessionData}=await db.auth.getSession(); const user=sessionData.session?.user;
  if(!user)return location.replace('index.html');
  const {data:profile,error:profileError}=await db.from('profiles').select('full_name,role,active').eq('id',user.id).maybeSingle();
  if(profileError||!profile?.active||profile.role!=='driver'){await db.auth.signOut();return location.replace('index.html');}
  document.getElementById('driverName').textContent=profile.full_name||user.email;
  document.getElementById('driverLogout').addEventListener('click',async()=>{await db.auth.signOut();location.replace('index.html');});

  const payrollTypeLabel={salary:'Salaire acquis',bonus:'Prime exceptionnelle',payment:'Paiement versé'};
  const payrollPeriodLabel=(start,end)=>start&&end?`${new Intl.DateTimeFormat('fr-FR',{dateStyle:'short'}).format(new Date(`${start}T12:00:00`))} → ${new Intl.DateTimeFormat('fr-FR',{dateStyle:'short'}).format(new Date(`${end}T12:00:00`))}`:'—';
  async function loadMyPayroll(){
    const body=document.getElementById('myPayrollEntries');
    const {data,error}=await db.rpc('driver_get_my_payroll');
    if(error||!data){
      body.innerHTML='<tr><td colspan="5">Suivi de rémunération indisponible. Contacte l’administration.</td></tr>';
      document.getElementById('myPayrollTotalDue').textContent='—';
      document.getElementById('myPayrollMonthlySalary').textContent='—';
      document.getElementById('myPayrollTotalPaid').textContent='—';
      return;
    }
    if(!data.configured){
      document.getElementById('myPayrollMonthlySalary').textContent='Non configuré';
      document.getElementById('myPayrollTotalPaid').textContent=euros(data.total_paid_cents);
      document.getElementById('myPayrollTotalDue').textContent='Non configurée';
      document.getElementById('myPayrollPeriod').textContent='—';
      document.getElementById('myPayrollPeriodDue').textContent='—';
      body.innerHTML='<tr><td colspan="5">La rémunération n’a pas encore été configurée par l’administration.</td></tr>';
      return;
    }
    document.getElementById('myPayrollMonthlySalary').textContent=euros(data.salary_monthly_cents??data.salary_per_period_cents);
    document.getElementById('myPayrollTotalPaid').textContent=euros(data.total_paid_cents);
    document.getElementById('myPayrollTotalDue').textContent=euros(data.total_due_cents);
    document.getElementById('myPayrollPeriod').textContent=payrollPeriodLabel(data.current_period_start,data.current_period_end);
    document.getElementById('myPayrollPeriodDue').textContent=euros(data.current_period_due_cents);
    body.innerHTML=data.entries?.length?data.entries.map(entry=>{const label=entry.entry_type==='payment'&&entry.payment_source==='cash'?'Paiement depuis la caisse':entry.entry_type==='payment'&&entry.payment_source==='external'?'Paiement externe':entry.entry_type==='payment'&&entry.payment_source==='historical'?'Paiement antérieur':payrollTypeLabel[entry.entry_type]||entry.entry_type;return `<tr><td>${date(entry.created_at)}</td><td>${escape(label)}</td><td>${escape(payrollPeriodLabel(entry.period_start,entry.period_end))}</td><td>${entry.entry_type==='payment'?'−':'+'}${euros(entry.amount_cents)}</td><td>${escape(entry.note||'—')}</td></tr>`;}).join(''):'<tr><td colspan="5">Aucun mouvement de rémunération enregistré.</td></tr>';
  }

  let driverChats=[], selectedChatOrder=null;
  const caliChatRequest=async payload=>{
    const {data:current}=await db.auth.getSession();
    const response=await fetch(window.TOURNEO_CONFIG.cali29ChatBridgeUrl,{method:'POST',headers:{'Content-Type':'application/json',apikey:window.TOURNEO_CONFIG.cali29PublishableKey,Authorization:`Bearer ${current.session?.access_token||''}`},body:JSON.stringify(payload)});
    const responseText=await response.text();let result={};try{result=responseText?JSON.parse(responseText):{};}catch{result={raw:responseText};}if(!response.ok){console.error('CALI29 chat HTTP error:',{status:response.status,body:responseText});const error=new Error(result.error||result.code||result.message||`bridge_http_${response.status}`);error.status=response.status;throw error;}return result;
  };
  const chatUnavailableMessage=error=>error.message==='bridge_unauthorized'?'Le pont CALI29 refuse l’appel (401). L’administrateur doit vérifier sa configuration Supabase.':'Discussions momentanément indisponibles.';
  async function loadDriverChats(){
    const list=document.getElementById('driverChatList');
    try{
      const {chats=[]}=await caliChatRequest({action:'list'});driverChats=chats;
      list.innerHTML=chats.length?chats.map(chat=>`<button type="button" class="driver-chat-item${selectedChatOrder===chat.tourneo_order_id?' is-selected':''}" data-chat-order="${escape(chat.tourneo_order_id)}"><strong>Commande #${escape(chat.orders?.order_number||chat.tourneo_order_reference||'CALI29')}</strong><small>${chat.status==='open'?'Discussion ouverte':`Terminée · ${chat.close_reason==='delivered'?'livrée':'annulée'}`}</small></button>`).join(''):'<p class="empty-state">Aucune discussion attribuée pour le moment.</p>';
    }catch(error){console.error(error);list.innerHTML=`<p class="chat-admin-error">${escape(chatUnavailableMessage(error))}</p>`;}
  }
  async function showDriverChat(orderId){
    selectedChatOrder=orderId;const thread=document.getElementById('driverChatThread');thread.innerHTML='<p class="empty-state">Chargement…</p>';
    try{
      const {chat,messages=[]}=await caliChatRequest({action:'messages',tourneo_order_id:orderId});
      thread.innerHTML=`<header class="chat-admin-thread-head"><div><strong>Commande #${escape(chat.tourneo_order_reference||'CALI29')}</strong><small>${chat.status==='open'?'Discussion ouverte':'Historique · discussion terminée'}</small></div></header><div class="chat-admin-messages">${messages.length?messages.map(m=>`<article class="chat-admin-message ${m.sender_role==='driver'?'is-own':''}"><strong>${escape(m.sender_name||m.sender_role)}</strong><small>${date(m.created_at)}</small><p>${escape(m.body)}</p></article>`).join(''):'<p class="empty-state">Aucun message pour le moment.</p>'}</div>${chat.status==='open'?'<form class="chat-admin-form" id="driverChatForm"><textarea name="message" maxlength="2000" required placeholder="Répondre au client…"></textarea><button class="primary-btn" type="submit">Envoyer</button></form>':''}`;
      const messagesBox=thread.querySelector('.chat-admin-messages');if(messagesBox)messagesBox.scrollTop=messagesBox.scrollHeight;
      document.getElementById('driverChatForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,message=new FormData(form).get('message').trim();if(!message)return;const button=form.querySelector('button');button.disabled=true;try{await caliChatRequest({action:'send',tourneo_order_id:orderId,message});await showDriverChat(orderId);}catch(error){say(error.message==='chat_closed'?'Cette discussion est fermée.':'Message non envoyé. Réessaie.',true);button.disabled=false;}});
      document.querySelectorAll('#driverChatList [data-chat-order]').forEach(button=>button.classList.toggle('is-selected',button.dataset.chatOrder===orderId));
    }catch(error){thread.innerHTML=`<p class="chat-admin-error">${escape(chatUnavailableMessage(error))}</p>`;}
  }
  document.getElementById('driverChatList').addEventListener('click',event=>{const button=event.target.closest('[data-chat-order]');if(button)showDriverChat(button.dataset.chatOrder);});
  document.getElementById('refreshDriverChats').addEventListener('click',async()=>{await loadDriverChats();if(selectedChatOrder)await showDriverChat(selectedChatOrder);});
  window.setInterval(()=>{const composer=document.querySelector('#driverChatThread textarea');if(selectedChatOrder&&(!composer||(document.activeElement!==composer&&!composer.value)))showDriverChat(selectedChatOrder);},8000);

  async function load(){
    await loadMyPayroll();
    const [{data:orders,error:ordersError},{data:tours,error:toursError}]=await Promise.all([
      db.from('orders').select('id,order_number,customer_name,address,expected_total,status,created_at,tour_id,source_system').eq('source_system','tourneo').eq('assigned_driver_id',user.id).order('created_at',{ascending:false}).limit(250),
      db.from('tours').select('id,status,created_at').eq('driver_id',user.id).in('status',['planned','in_progress','submitted']).order('created_at',{ascending:false}).limit(50)
    ]);
    if(ordersError||toursError){say('Les commandes ou tournées ne sont pas disponibles. Recharge ou contacte l’administrateur.',true);return;}
    const rows=orders||[],openTours=tours||[];document.getElementById('driverOrdersCount').textContent=rows.length;
    document.getElementById('driverOrders').innerHTML=rows.length?rows.map(o=>{
      let action='';
      if(o.status==='assigned')action=`<button class="primary-btn driver-action" data-action="in_delivery" data-id="${escape(o.id)}">Démarrer la livraison</button>`;
      if(o.status==='in_delivery')action=`<button class="primary-btn driver-action" data-action="delivered" data-id="${escape(o.id)}">Livrée</button><button class="secondary-btn driver-action" data-action="not_delivered" data-id="${escape(o.id)}">Non livrée</button>`;
      return `<tr><td>#${escape(o.order_number)}${o.source_system==='cali29'?'<small class="muted"> · CALI29</small>':''}</td><td>${escape(o.address)}</td><td>${euros(o.expected_total)}</td><td><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span>${action?`<div class="driver-row-actions">${action}</div>`:''}</td></tr>`;
    }).join(''):'<tr><td colspan="4">Aucune commande attribuée pour le moment.</td></tr>';
    document.getElementById('driverTours').innerHTML=openTours.length?openTours.map(t=>`<div class="driver-tour-row"><span><strong>${t.status==='in_progress'?'Tournée en cours':t.status==='submitted'?'Clôture envoyée · en attente de validation':'Tournée prévue'}</strong><small>${new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium',timeStyle:'short'}).format(new Date(t.created_at))}</small></span>${t.status==='planned'?`<button class="primary-btn start-tour" data-id="${escape(t.id)}">Démarrer</button>`:t.status==='submitted'?'<span class="order-status status-pending">En attente</span>':'<span class="is-active">Active</span>'}</div>`).join(''):'<p class="empty-state">Aucune tournée ouverte.</p>';
    const liveTours=openTours.filter(t=>['planned','in_progress'].includes(t.status));
    const currentTour=liveTours.length===1?liveTours[0]:null;
    if(liveTours.length>1)say('Plusieurs tournées ouvertes sont associées à ton compte. Contacte l’administration avant toute nouvelle opération.',true);
    const closureForm=document.getElementById('closureForm');closureForm.hidden=!currentTour;closureForm.dataset.tourId=currentTour?.id||'';
    const {data:stock,error:stockError}=await db.from('stock_balances').select('id,quantity_on_hand,quantity_reserved,products(name,unit)').eq('driver_id',user.id).order('updated_at',{ascending:false}).limit(300);
    if(stockError){document.getElementById('driverStock').innerHTML='<tr><td colspan="4">Stock indisponible.</td></tr>';document.getElementById('driverStockCount').textContent='—';return;}
    document.getElementById('driverStockCount').textContent=stock.length;
    document.getElementById('driverStock').innerHTML=stock.length?stock.map(s=>`<tr><td>${escape(s.products?.name||'Produit')} · ${escape(s.products?.unit||'')}</td><td>${escape(s.quantity_on_hand)}</td><td>${escape(s.quantity_reserved)}</td><td>${escape(Number(s.quantity_on_hand)-Number(s.quantity_reserved))}</td></tr>`).join(''):'<tr><td colspan="4">Aucun stock attribué.</td></tr>';
    await loadDriverChats();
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
    if(status==='delivered'){try{await caliChatRequest({action:'close',tourneo_order_id:button.dataset.id,reason:'delivered'});}catch(error){console.warn('Le chat sera fermé à sa prochaine synchronisation:',error);}}
    say(status==='delivered'?'Livraison confirmée, stock mis à jour et discussion clôturée.':status==='not_delivered'?'Échec enregistré, réservation libérée.':'Livraison démarrée.');await load();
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
    .on('postgres_changes',{event:'*',schema:'public',table:'tours',filter:`driver_id=eq.${user.id}`},load)
    .on('postgres_changes',{event:'*',schema:'public',table:'driver_payroll_entries',filter:`driver_id=eq.${user.id}`},loadMyPayroll).subscribe();
  window.setInterval(loadDriverChats,30000);
});
