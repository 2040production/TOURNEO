document.addEventListener('DOMContentLoaded',async()=>{
  const db=window.tourneoSupabase; const alertBox=document.getElementById('driverAlert');
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const displayOrderUnit=value=>{
    const raw=String(value??'').trim();
    const measure=String.raw`(?:\d+(?:[.,]\d+)?\s*)?(?:g|gr|grammes?|kg|mg|ml|cl|l|u|unité|unités|pièce|pièces)`;
    if(new RegExp(`^${measure}$`,'iu').test(raw))return raw;
    return raw.match(new RegExp(`(?:—|–|-)\\s*(${measure})\\s*$`,'iu'))?.[1]?.trim()||'';
  };
  const displayOrderName=value=>String(value??'').trim().replace(/\s+\((?:description\b|découvrez\b)[\s\S]*\)\s*$/iu,'').trim();
  const euros=value=>new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format((Number(value)||0)/100);
  const say=(text,bad=false)=>window.tourneoFeedback.show(alertBox,text,bad);
  const statusLabel=status=>({'pending':'À attribuer','assigned':'À livrer','in_delivery':'En livraison','delivered':'Livrée','not_delivered':'Non livrée','cancelled':'Annulée'})[status]||status;
  const renderDriverTours=(tours,orders)=>tours.length?tours.map(t=>{
    const assigned=orders.filter(order=>order.tour_id===t.id);
    const closed=['closed','cancelled'].includes(t.status);
    const active=t.status==='in_progress';
    const label=t.status==='in_progress'?'Tournée en cours':t.status==='submitted'?'Clôture en attente':t.status==='closed'?'Tournée clôturée':t.status==='cancelled'?'Tournée annulée':'Tournée prévue';
    const dateLabel=new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium',timeStyle:'short'}).format(new Date(t.created_at));
    const countLabel=assigned.length+' commande'+(assigned.length===1?'':'s');
    if(closed)return `<div class="driver-tour-disclosure is-closed ${t.status==='closed'?'is-completed':'is-cancelled'}"><div class="driver-tour-closed-summary"><span><strong>${label}</strong><small>${dateLabel} · ${countLabel}</small></span><span class="order-status status-${t.status==='closed'?'delivered':'cancelled'}">Terminée</span></div></div>`;
    const items=assigned.length?assigned.map(order=>`<li class="driver-tour-order"><div><strong>#${escape(order.order_number)}${order.source_system==='cali29'?' · CALI29':''}</strong><small>${escape(order.address||'Adresse non renseignée')}</small></div><span class="order-status status-${escape(order.status)}">${escape(statusLabel(order.status))}</span></li>`).join(''):'<li class="driver-tour-empty">Aucune commande affectée à cette tournée.</li>';
    return `<details class="driver-tour-disclosure${active?' is-current is-in-progress':t.status==='planned'?' is-planned':' is-submitted'}"><summary><span><strong>${label}</strong><small>${dateLabel} · ${countLabel}</small></span><span class="driver-tour-chevron" aria-hidden="true"></span></summary><div class="driver-tour-content"><ul>${items}</ul>${t.status==='planned'?`<button class="primary-btn start-tour" data-id="${escape(t.id)}">Démarrer la tournée</button>`:''}</div></details>`;
  }).join(''):'<p class="empty-state">Aucune tournée.</p>';
  const date=value=>new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value));
  const syncCustomerOrderStatus=async()=>{
    try{
      let {data,error}=await db.functions.invoke('sync-cali29-status',{body:{}});
      if(error&&(error.context?.status===401||error.status===401)){
        const {data:refreshed,error:refreshError}=await db.auth.refreshSession();
        if(!refreshError&&refreshed.session)({data,error}=await db.functions.invoke('sync-cali29-status',{body:{}}));
      }
      return !error&&data?.success===true&&Number(data.failed||0)===0&&Number(data.pending||0)===0;
    }catch(error){console.warn('Synchronisation du statut CALI29 différée:',error);return false;}
  };
  if(!db)return say('Connexion Supabase indisponible.');
  const {data:sessionData}=await db.auth.getSession(); const user=sessionData.session?.user;
  if(!user)return location.replace('index.html');
  const {data:profile,error:profileError}=await db.from('profiles').select('full_name,role,active').eq('id',user.id).maybeSingle();
  if(profileError){document.body.insertAdjacentHTML('afterbegin','<p role="alert" style="padding:16px;background:#28213e;color:white">Vérification du compte indisponible. Vérifie ta connexion puis recharge la page.</p>');return;}
  if(profileError||!profile?.active||profile.role!=='driver'){await window.tourneoPush?.disable().catch(()=>{});await db.auth.signOut({scope:'local'});return location.replace('index.html');}
  document.getElementById('driverName').textContent=profile.full_name||user.email;
  async function loadMyCash(){
    const target=document.getElementById('driverCashBalance');if(!target)return;
    try{
      const {data,error}=await db.rpc('driver_get_my_cash_snapshot');
      if(error||data?.balance_cents==null)throw error||new Error('cash_unavailable');
      target.textContent=euros(data.balance_cents);target.removeAttribute('title');
    }catch{target.textContent='Indisponible';target.title='Le solde de caisse ne peut pas être chargé pour le moment.';}
  }
  const chatRequest=async payload=>{
    const config=window.TOURNEO_CONFIG||{};
    if(!config.cali29ChatBridgeUrl||!config.cali29PublishableKey)throw new Error('Le pont de discussion n’est pas configuré.');
    const send=async token=>{const response=await fetch(config.cali29ChatBridgeUrl,{method:'POST',headers:{'Content-Type':'application/json',apikey:config.cali29PublishableKey,Authorization:`Bearer ${token}`},body:JSON.stringify(payload)});const result=await response.json().catch(()=>({}));return {response,result};};
    const {data,error:sessionError}=await db.auth.getSession();if(sessionError)throw sessionError;
    let session=data.session;if(!session)throw new Error('Session livreur expirée. Reconnecte-toi.');
    let {response,result}=await send(session.access_token);
    if(response.status===401&&result.error==='invalid_tourneo_session'){
      const {data:refreshed,error}=await db.auth.refreshSession();
      if(!error&&refreshed.session)({response,result}=await send(refreshed.session.access_token));
    }
    if(!response.ok)throw new Error(result.error||'Discussion indisponible.');return result;
  };
  const chatErrorLabel=error=>({
    invalid_attachment:'Photo invalide. Choisis une image JPG, PNG ou WEBP.',
    attachment_too_large:'Photo trop volumineuse malgré la compression. Choisis une image plus légère.',
    attachment_upload_failed:'La photo n’a pas pu être stockée. Réessaie.'
  })[error?.message]||error?.message||'Discussion indisponible.';
  const renderDriverChat=(panel,chat,messages)=>{
    panel.innerHTML=`<div class="driver-chat-messages">${messages.map(m=>`<article class="driver-chat-message ${m.sender_role==='driver'?'is-own':''}"><strong>${escape(m.sender_name||m.sender_role)}</strong><small>${date(m.created_at)}</small>${m.attachment_url?`<a class="chat-image-link" href="${escape(m.attachment_url)}" target="_blank" rel="noopener"><img class="chat-attachment" src="${escape(m.attachment_url)}" alt="Photo envoyée dans la discussion" loading="lazy"></a>`:''}<p>${escape(m.body)}</p>${m.sender_role===('driver')?window.chatReceipt?.('cali-bridge',m.id,m.read_at)||'':''}</article>`).join('')||'<p class="admin-note">Aucun message pour le moment.</p>'}</div>${chat.status==='open'?'<form class="driver-chat-form"><textarea name="message" rows="2" maxlength="500" placeholder="Écrire au client et à l’administration…"></textarea><label class="chat-attachment-picker">Ajouter une photo<input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif" capture="environment"></label><button class="primary-btn" type="submit">Envoyer</button></form>':'<p class="admin-note">Discussion terminée. L’historique reste consultable pendant 90 jours.</p>'}`;
  };
  async function openOrderChat(chatButton){
    const orderId=chatButton.dataset.chatOrder,scope=chatButton.closest('.driver-order-chat-card')||chatButton.closest('.driver-order-details');
    const panel=scope?.querySelector('[data-chat-panel="' + CSS.escape(orderId) + '"]');if(!panel)return;
    const cardTrigger=chatButton.matches('.driver-order-chat-trigger');
    if(!panel.hidden){panel.hidden=true;if(cardTrigger)chatButton.setAttribute('aria-expanded','false');else chatButton.textContent='Ouvrir la discussion';return;}
    panel.hidden=false;if(cardTrigger)chatButton.setAttribute('aria-expanded','true');
    const conversation=panel.querySelector('[data-order-chat-id]')||panel;
    conversation.innerHTML='<p class="admin-note">Chargement de la discussion…</p>';
    try{const {chat,messages=[]}=await chatRequest({action:'read',tourneo_order_id:orderId});renderDriverChat(conversation,chat,messages);if(!cardTrigger)chatButton.textContent='Fermer la discussion';}
    catch(error){conversation.innerHTML='<p class="admin-note is-error">' + escape(chatErrorLabel(error)) + '</p>';}
  }
  // Actualiser les accusés sans remplacer le formulaire ni interrompre la saisie.
  setInterval(async()=>{
    if(document.hidden)return;
    for(const panel of document.querySelectorAll('[data-chat-panel]:not([hidden])')){
      if(!panel.getClientRects().length)continue;
      const orderId=panel.dataset.chatPanel;
      if(!orderId)continue;
      try{
        const {messages=[]}=await chatRequest({action:'read',tourneo_order_id:orderId});
        const byId=new Map(messages.map(m=>[m.id,m.read_at]));
        panel.querySelectorAll('[data-receipt-kind="cali-bridge"]').forEach(node=>{
          const time=byId.get(node.dataset.receiptId);
          node.textContent=window.chatReceiptTime(time);node.classList.toggle('is-read',!!time);
        });
      }catch{}
    }
  },30000);
  let internalChats=[],selectedInternalChatId=null;
  let clientUnread=0,teamUnread=0,collabUnread=0,collabNotices=[];
  let bellOrders=[];
  window.mountAccountBell({host:document.querySelector('.admin-user'),key:'tourneo-driver:'+user.id,
    load:async()=>{
      const rows=bellOrders.filter(o=>o.status==='assigned').slice(0,40).map(o=>({id:'order:'+o.id+':assigned:'+o.updated_at,title:'Nouvelle affectation · #'+o.order_number,body:'Commande à livrer',date:o.updated_at,target:'orders'}));
      const [pay,stock]=await Promise.all([
        db.from('driver_payroll_entries').select('id,entry_type,amount_cents,created_at').eq('driver_id',user.id).order('created_at',{ascending:false}).limit(30),
        db.from('stock_movements').select('id,movement_type,quantity,created_at,products(name,unit)').eq('driver_id',user.id).eq('movement_type','replenishment').order('created_at',{ascending:false}).limit(30)]);
      const {data:holds}=await db.rpc('driver_order_hold_notifications');
      for(const h of holds||[])rows.unshift({id:'hold:'+h.reference+':'+h.updated_at,title:h.active?'Commande en attente':'Commande reprise',body:h.reason||h.reference,date:h.updated_at,target:'orders'});
      for(const p of pay.data||[])rows.unshift({id:'pay:'+p.id,title:p.entry_type==='payment'?'Paiement enregistré':p.entry_type==='bonus'?'Prime enregistrée':'Salaire acquis',body:euros(p.amount_cents),date:p.created_at,target:'payroll'});
      for(const s of stock.data||[])rows.unshift({id:'stock:'+s.id,title:'Réassort reçu',body:`${s.products?.name||'Produit'} · ${s.quantity} ${s.products?.unit||''}`,date:s.created_at,target:'stock'});
      for(const [id,c] of chatsByOrder)if(c.unread_count>0)rows.unshift({id:'chat:'+id+':'+c.unread_count,title:'Discussion client',body:c.unread_count+' message(s) non lu(s)',target:'messages'});
      const {data:decisions,error:decisionError}=await db.from('collaborator_delivery_declarations')
        .select('order_id,amount_cents,status,reviewed_at').eq('driver_id',user.id).in('status',['approved','rejected'])
        .order('reviewed_at',{ascending:false}).limit(50);
      if(!decisionError)for(const d of decisions||[])rows.unshift({id:'collab-review:'+d.order_id+':'+d.reviewed_at,
        title:d.status==='approved'?'Encaissement validé':'Encaissement refusé',
        body:'Commande #'+(bellOrders.find(o=>o.id===d.order_id)?.order_number||'')+' · '+euros(d.amount_cents),
        date:d.reviewed_at,target:'orders'});
      for(const m of collabNotices)rows.unshift({id:'collab-message:'+m.message_id,title:'Message collaborateur',body:m.body,date:m.created_at,target:'messages'});
      if(teamUnread)rows.unshift({id:'team:'+teamUnread,title:'Discussion interne',body:teamUnread+' message(s) non lu(s)',target:'messages'});
      return rows;
    },navigate:r=>document.querySelector('[data-driver-nav="'+r.target+'"]')?.click()});
  const orderReadKey='tourneo-driver-orders-read-'+user.id;
  function updateOrderBadge(rows){
    const badge=document.querySelector('[data-driver-order-badge]');if(!badge)return;
    const last=localStorage.getItem(orderReadKey)||'1970-01-01T00:00:00.000Z';
    const n=rows.filter(o=>o.status==='assigned'&&o.updated_at>last).length;
    badge.hidden=!n;badge.textContent=n>99?'99+':String(n);
  }
  document.querySelector('[data-driver-nav="orders"]')?.addEventListener('click',()=>{
    localStorage.setItem(orderReadKey,new Date().toISOString());
    const b=document.querySelector('[data-driver-order-badge]');if(b)b.hidden=true;
  });
  function updateDriverMessageBadge(){
    window.accountBellRefresh?.();
    const badge=document.querySelector('[data-driver-message-badge]');if(!badge)return;
    const n=clientUnread+teamUnread+collabUnread;badge.textContent=n>99?'99+':String(n);badge.hidden=!n;badge.setAttribute('aria-label',n+' messages non lus');
  }
  async function loadInternalChats(){
    const unread=await db.rpc('internal_chat_unread_count');
    if(!unread.error){teamUnread=Number(unread.data)||0;updateDriverMessageBadge();}
    const list=document.getElementById('internalChatList');if(!list)return;
    const {data,error}=await db.from('internal_chats').select('id,participant_a,participant_b,participant_a_name,participant_b_name,status,created_at,updated_at,closed_at').or(`participant_a.eq.${user.id},participant_b.eq.${user.id}`).order('updated_at',{ascending:false}).limit(150);
    if(error){list.innerHTML='<p class="chat-admin-error">Messagerie interne indisponible. Recharge la page ou contacte l’administration.</p>';return;}
    internalChats=data||[];
    const thread=document.getElementById('internalChatThread');
    const active=document.activeElement,focused=thread?.contains(active);
    if(thread)document.querySelector('.driver-internal-layout')?.append(thread);
    list.innerHTML=internalChats.length?internalChats.map(c=>{
      const selected=c.id===selectedInternalChatId,open=c.status==='open';
      const name=c.participant_a===user.id?c.participant_b_name:c.participant_a_name;
      return `<article class="driver-order-chat-card ${open?'is-chat-open':'is-chat-closed'}"><button class="driver-order-chat-trigger" type="button" data-internal-chat="${escape(c.id)}" aria-expanded="${selected}"><span class="driver-order-chat-heading"><strong>${escape(name||'Collaborateur')}</strong><small>${date(c.updated_at)}</small></span><strong class="driver-order-chat-total">${open?'Ouverte':'Clôturée'}</strong><span class="driver-order-chat-chevron" aria-hidden="true"></span></button><div class="driver-order-chat-expanded" ${selected?'':'hidden'}></div></article>`;
    }).join(''):'<p class="empty-state">Aucune discussion interne pour le moment. L’administration peut en démarrer une depuis ta fiche.</p>';
    list.querySelector('.driver-order-chat-expanded:not([hidden])')?.append(thread);
    if(focused&&active?.isConnected)active.focus({preventScroll:true});
  }
  async function showInternalChat(chatId){
    void db.rpc('mark_internal_chat_read',{p_chat:chatId}).then(async()=>{const r=await db.rpc('internal_chat_unread_count');if(!r.error){teamUnread=Number(r.data)||0;updateDriverMessageBadge();}});
    selectedInternalChatId=chatId;const thread=document.getElementById('internalChatThread'),chat=internalChats.find(c=>c.id===chatId);if(!chat)return;
    const {data:messages,error}=await db.from('internal_chat_messages').select('id,sender_id,sender_name,body,attachment_path,created_at').eq('chat_id',chatId).order('created_at',{ascending:true}).limit(500);
    if(error){thread.innerHTML='<p class="chat-admin-error">Lecture des messages impossible.</p>';return;}
    const rows=messages||[],paths=rows.filter(m=>m.attachment_path).map(m=>m.attachment_path),signed=paths.length?(await db.storage.from('internal-chat-attachments').createSignedUrls(paths,3600)).data||[]:[],urls=new Map(signed.map(x=>[x.path,x.signedUrl]));
    thread.innerHTML=`<header class="internal-chat-thread-head"><div><strong>${escape(chat.participant_a===user.id?chat.participant_b_name:chat.participant_a_name)}</strong><small>${chat.status==='open'?'Conversation interne ouverte':'Clôturée · historique disponible 90 jours'}</small></div></header><div class="internal-chat-messages">${rows.length?rows.map(m=>`<article class="internal-chat-message ${m.sender_id===user.id?'is-own':''}"><strong>${escape(m.sender_name)}</strong><small>${date(m.created_at)}</small>${m.attachment_path&&urls.get(m.attachment_path)?`<a class="chat-image-link" href="${escape(urls.get(m.attachment_path))}" target="_blank" rel="noopener"><img class="chat-attachment" src="${escape(urls.get(m.attachment_path))}" alt="Photo partagée" loading="lazy"></a>`:''}<p>${escape(m.body)}</p>${m.sender_id===user.id?window.chatReceipt?.('internal',m.id)||'':''}</article>`).join(''):'<p class="internal-chat-empty">Aucun message pour le moment.</p>'}</div>${chat.status==='open'?'<form class="internal-chat-form"><textarea name="message" rows="2" maxlength="500" placeholder="Écrire un message à l’administration…"></textarea><label class="chat-attachment-picker">Ajouter une photo<input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif" capture="environment"></label><button class="primary-btn" type="submit">Envoyer</button></form>':'<p class="empty-state">Discussion clôturée. Les messages et photos seront supprimés après 90 jours.</p>'}`;
    const box=thread.querySelector('.internal-chat-messages');if(box)box.scrollTop=box.scrollHeight;
  }
  async function refreshInternalChatMessages(chatId){
    if(selectedInternalChatId!==chatId)return;
    const thread=document.getElementById('internalChatThread'),previous=thread?.querySelector('.internal-chat-messages');if(!previous)return;
    const {data:rows,error}=await db.from('internal_chat_messages').select('id,sender_id,sender_name,body,attachment_path,created_at').eq('chat_id',chatId).order('created_at',{ascending:true}).limit(500);
    if(error)return;
    if(!document.hidden && previous.getClientRects().length)void db.rpc('mark_internal_chat_read',{p_chat:chatId});
    const paths=(rows||[]).filter(m=>m.attachment_path).map(m=>m.attachment_path),signed=paths.length?(await db.storage.from('internal-chat-attachments').createSignedUrls(paths,3600)).data||[]:[],urls=new Map(signed.map(x=>[x.path,x.signedUrl]));
    const nearBottom=previous.scrollHeight-previous.scrollTop-previous.clientHeight<48,box=document.createElement('div');box.className='internal-chat-messages';
    box.innerHTML=(rows||[]).length?(rows||[]).map(m=>`<article class="internal-chat-message ${m.sender_id===user.id?'is-own':''}"><strong>${escape(m.sender_name)}</strong><small>${date(m.created_at)}</small>${m.attachment_path&&urls.get(m.attachment_path)?`<a class="chat-image-link" href="${escape(urls.get(m.attachment_path))}" target="_blank" rel="noopener"><img class="chat-attachment" src="${escape(urls.get(m.attachment_path))}" alt="Photo partagée" loading="lazy"></a>`:''}<p>${escape(m.body)}</p>${m.sender_id===user.id?window.chatReceipt?.('internal',m.id)||'':''}</article>`).join(''):'<p class="internal-chat-empty">Aucun message pour le moment.</p>';
    previous.replaceWith(box);if(nearBottom)box.scrollTop=box.scrollHeight;
  }
  document.getElementById('internalChatList')?.addEventListener('click',event=>{
    const b=event.target.closest('[data-internal-chat]');if(!b)return;
    const closing=selectedInternalChatId===b.dataset.internalChat;
    const thread=document.getElementById('internalChatThread'),list=b.closest('.internal-chat-list');
    document.querySelector('.driver-internal-layout')?.append(thread);
    list.querySelectorAll('.driver-order-chat-expanded').forEach(p=>p.hidden=true);
    list.querySelectorAll('[data-internal-chat]').forEach(t=>t.setAttribute('aria-expanded','false'));
    selectedInternalChatId=closing?null:b.dataset.internalChat;
    if(!closing){b.setAttribute('aria-expanded','true');const panel=b.nextElementSibling;panel.hidden=false;panel.append(thread);void showInternalChat(b.dataset.internalChat);}
  });
  document.getElementById('refreshInternalChats')?.addEventListener('click',async()=>{await loadInternalChats();if(selectedInternalChatId)await showInternalChat(selectedInternalChatId);});
  document.getElementById('internalChatThread')?.addEventListener('submit',async event=>{
    const form=event.target.closest('.internal-chat-form');if(!form)return;event.preventDefault();
    const values=new FormData(form),body=String(values.get('message')||'').trim(),file=values.get('image');if(!body&&!file?.size)return;
    const button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      if(file?.size){const blob=await window.tourneoCompressChatImage(file),path=`${selectedInternalChatId}/${crypto.randomUUID()}.jpg`,{error:uploadError}=await db.storage.from('internal-chat-attachments').upload(path,blob,{contentType:blob.type,upsert:false});if(uploadError)throw uploadError;const {error}=await db.rpc('send_internal_chat_attachment',{p_chat_id:selectedInternalChatId,p_path:path,p_body:body});if(error)throw error;}
      else{const {error}=await db.rpc('send_internal_chat_message',{p_chat_id:selectedInternalChatId,p_body:body});if(error)throw error;}
      form.elements.message.value='';form.elements.image.value='';await loadInternalChats();await refreshInternalChatMessages(selectedInternalChatId);button.disabled=false;
    }catch(error){console.error('Internal message send failed:',error);say(error?.photo?error.message:'Message non envoyé. Vérifie que la discussion est encore ouverte et que la photo peut être compressée.',true);button.disabled=false;}
  });
  window.setInterval(()=>{if(document.visibilityState==='visible')void loadInternalChats();},30000);
  let chatsByOrder=new Map(),pendingOrderAction=null;
  const orderStatusStorageKey=`tourneo-driver-order-statuses:${user.id}`;
  let previousOrderStatuses={};
  try{previousOrderStatuses=JSON.parse(localStorage.getItem(orderStatusStorageKey)||'{}')||{};}catch{}
  document.getElementById('driverLogout').addEventListener('click',async()=>{await window.tourneoPush?.disable().catch(()=>{});await db.auth.signOut({scope:'local'});location.replace('index.html');});

  const payrollTypeLabel={deduction:'Régularisation',salary:'Salaire acquis',bonus:'Prime exceptionnelle',payment:'Paiement versé'};
  const payrollPeriodLabel=(start,end)=>start&&end?`${new Intl.DateTimeFormat('fr-FR',{dateStyle:'short'}).format(new Date(`${start}T12:00:00`))} → ${new Intl.DateTimeFormat('fr-FR',{dateStyle:'short'}).format(new Date(`${end}T12:00:00`))}`:'—';
  function renderDriverPayrollProgress(data){
    const period=document.getElementById('driverPayrollProgressPeriod'),paidValue=document.getElementById('driverPayrollPaidValue'),dueValue=document.getElementById('driverPayrollDueValue'),caption=document.getElementById('driverPayrollProgressCaption'),track=document.getElementById('driverPayrollProgressTrack');
    if(!period||!paidValue||!dueValue||!caption||!track)return;
    if(!data?.configured){period.textContent='Suivi non configuré';paidValue.textContent='—';dueValue.textContent='—';caption.textContent='L’administration doit configurer ta période de rémunération.';track.innerHTML='<span class="is-paid" style="width:0%"></span><span class="is-due" style="width:100%"></span>';return;}
    const paid=Math.max(0,Number(data.current_period_paid_cents)||0),due=Math.max(0,Number(data.current_period_due_cents)||0),total=paid+due,paidPercent=total?Math.min(100,paid/total*100):0;
    period.textContent=payrollPeriodLabel(data.current_period_start,data.current_period_end);
    paidValue.textContent=euros(paid);dueValue.textContent=euros(due);
    caption.textContent=total?`${Math.round(paidPercent)} % de la rémunération acquise sur cette période a été versée.`:'Aucun mouvement enregistré sur cette période.';
    track.innerHTML=`<span class="is-paid" style="width:${paidPercent}%"></span><span class="is-due" style="width:${100-paidPercent}%"></span>`;
  }
  function renderDriverTourProgress(tours,orders){
    const title=document.getElementById('driverTourProgressTitle'),value=document.getElementById('driverTourProgressValue'),caption=document.getElementById('driverTourProgressCaption'),track=document.getElementById('driverTourProgressTrack');
    if(!title||!value||!caption||!track)return;
    const active=tours.find(t=>t.status==='in_progress'),planned=tours.find(t=>t.status==='planned');
    if(!active){title.textContent=planned?'Tournée prévue':'Aucune tournée en cours';value.textContent=planned?'À démarrer':'—';caption.textContent=planned?'Démarre la tournée dans l’onglet Tournées pour suivre son avancement.':'L’avancement apparaîtra au démarrage d’une tournée.';track.hidden=true;return;}
    const assigned=orders.filter(order=>order.tour_id===active.id),delivered=assigned.filter(order=>order.status==='delivered').length,inDelivery=assigned.filter(order=>order.status==='in_delivery').length,total=assigned.length,percent=total?Math.round(delivered/total*100):0;
    title.textContent='Tournée en cours';value.textContent=`${delivered} / ${total} livrée${total>1?'s':''}`;caption.textContent=total?`${inDelivery} en livraison · ${Math.max(0,total-delivered-inDelivery)} à traiter`:'Aucune commande affectée à cette tournée.';track.hidden=false;track.innerHTML=`<span class="is-tour" style="width:${percent}%"></span>`;
  }
  async function loadMyPayroll(){
    const body=document.getElementById('myPayrollEntries');
    const {data,error}=await db.rpc('driver_get_my_payroll');
    if(error||!data){
      renderDriverPayrollProgress(null);
      body.innerHTML='<tr><td colspan="5">Suivi de rémunération indisponible. Contacte l’administration.</td></tr>';
      document.getElementById('myPayrollTotalDue').textContent='—';
      document.getElementById('myPayrollMonthlySalary').textContent='—';
      document.getElementById('myPayrollTotalPaid').textContent='—';
      return;
    }
    renderDriverPayrollProgress(data);
    if(!data.configured){
      document.getElementById('myPayrollMonthlySalary').textContent='Non configuré';
      document.getElementById('myPayrollTotalPaid').textContent=euros(data.total_paid_cents);
      document.getElementById('myPayrollTotalDue').textContent='Non configurée';
      document.getElementById('myPayrollPeriod').textContent='—';
      body.innerHTML='<tr><td colspan="5">La rémunération n’a pas encore été configurée par l’administration.</td></tr>';
      return;
    }
    document.getElementById('myPayrollMonthlySalary').textContent=euros(data.salary_monthly_cents??data.salary_per_period_cents);
    document.getElementById('myPayrollTotalPaid').textContent=euros(data.total_paid_cents);
    document.getElementById('myPayrollTotalDue').textContent=euros(data.total_due_cents);
    document.getElementById('myPayrollPeriod').textContent=payrollPeriodLabel(data.current_period_start,data.current_period_end);
    body.innerHTML=data.entries?.length?data.entries.map(entry=>{const label=entry.entry_type==='payment'&&entry.payment_source==='cash'?'Paiement depuis la caisse':entry.entry_type==='payment'&&entry.payment_source==='external'?'Paiement externe':entry.entry_type==='payment'&&entry.payment_source==='historical'?'Paiement antérieur':payrollTypeLabel[entry.entry_type]||entry.entry_type;return `<tr><td>${date(entry.created_at)}</td><td>${escape(label)}</td><td>${escape(payrollPeriodLabel(entry.period_start,entry.period_end))}</td><td>${['payment','deduction'].includes(entry.entry_type)?'−':'+'}${euros(entry.amount_cents)}</td><td>${escape(entry.note||'—')}</td></tr>`;}).join(''):'<tr><td colspan="5">Aucun mouvement de rémunération enregistré.</td></tr>';
  }

  function driverAmountLabel(o){
    if(o.source_system!=='collaborator')return euros(o.expected_total);
    const d=declarations.get(o.id);
    if(d?.status==='approved')return 'Validé · '+euros(d.amount_cents);
    if(d?.status==='pending')return 'En attente de validation · '+euros(d.amount_cents);
    return 'Montant reçu à déclarer';
  }
  let collaboratorOrders=new Set(), declarations=new Map();
  async function load(){
    void loadMyCash();
    await loadMyPayroll();
    const [{data:orders,error:ordersError},{data:tours,error:toursError}]=await Promise.all([
      db.from('orders').select('id,order_number,customer_name,address,instructions,expected_total,status,created_at,updated_at,delivered_at,tour_id,source_system,external_reference,non_delivery_reason,cancellation_reason,order_items(product_name,unit,quantity)').in('source_system',['tourneo','cali29','collaborator']).eq('assigned_driver_id',user.id).order('created_at',{ascending:false}).limit(250),
      db.from('tours').select('id,status,created_at,closed_at').eq('driver_id',user.id).in('status',['planned','in_progress','submitted','closed','cancelled']).order('created_at',{ascending:false}).limit(50)
    ]);
    if(ordersError||toursError){say('Les commandes ou tournées ne sont pas disponibles. Recharge ou contacte l’administrateur.',true);return;}
    const rows=orders||[],openTours=tours||[];
    collaboratorOrders=new Set(rows.filter(o=>o.source_system==='collaborator').map(o=>o.id));
    declarations=new Map();
    if(collaboratorOrders.size){
      const {data:ds,error:de}=await db.from('collaborator_delivery_declarations').select('order_id,status,amount_cents').in('order_id',[...collaboratorOrders]);
      if(!de)declarations=new Map((ds||[]).map(d=>[d.order_id,d]));
    }
    bellOrders=rows;updateOrderBadge(rows);window.accountBellRefresh?.();
    const latestClosure=openTours.filter(t=>t.status==='closed'&&t.closed_at).sort((a,b)=>new Date(b.closed_at)-new Date(a.closed_at))[0];
    const cutoff=latestClosure?new Date(latestClosure.closed_at).getTime():null;
    const bucketFor=order=>{const final=['delivered','cancelled','not_delivered'].includes(order.status);return cutoff!==null&&new Date(order.created_at).getTime()<=cutoff&&final?'history':'current';};
    const currentRows=rows.filter(order=>bucketFor(order)==='current'),historyRows=rows.filter(order=>bucketFor(order)==='history');
    document.getElementById('driverOrdersCount').textContent=currentRows.filter(order=>order.status==='assigned').length;
    document.getElementById('driverOrdersInProgressCount').textContent=currentRows.filter(order=>order.status==='in_delivery').length;
    document.getElementById('driverOrdersDeliveredCount').textContent=currentRows.filter(order=>order.status==='delivered').length;
    const startableTours=new Map(openTours.filter(t=>['planned','in_progress'].includes(t.status)).map(t=>[t.id,t]));
    let orderChatsUnavailable=false;
    try{const result=await chatRequest({action:'list'});chatsByOrder=new Map((result.chats||[]).map(chat=>[chat.tourneo_order_id,chat]));}
    catch(error){console.warn('Discussions CALI29 indisponibles pour le livreur:',error);chatsByOrder=new Map();orderChatsUnavailable=true;}
    const unreadMessages=[...chatsByOrder.values()].reduce((total,chat)=>total+Math.max(0,Number(chat.unread_count)||0),0);
    const messageBadge=document.querySelector('[data-driver-message-badge]');
    const {data:collabMessages,error:collabMessageError}=await db.rpc('driver_collaborator_chat_notifications');
    if(!collabMessageError){collabNotices=collabMessages||[];collabUnread=collabNotices.length;}
    clientUnread=unreadMessages;updateDriverMessageBadge();
    const newAssignments=rows.filter(order=>order.status==='assigned'&&previousOrderStatuses[order.id]!=='assigned');
    if(newAssignments.length)say(`${newAssignments.length} nouvelle${newAssignments.length>1?'s':''} commande${newAssignments.length>1?'s':''} affectée${newAssignments.length>1?'s':''} à ta tournée.`);
    previousOrderStatuses=Object.fromEntries(rows.map(order=>[order.id,order.status]));try{localStorage.setItem(orderStatusStorageKey,JSON.stringify(previousOrderStatuses));}catch{}
    const orderRowsHtml=rows.map(o=>{
      const commandBucket=bucketFor(o);
      let action='';
      if(o.status==='assigned'){const tour=startableTours.get(o.tour_id);action=`${tour?`<button class="primary-btn driver-action" data-action="in_delivery" data-id="${escape(o.id)}">${tour.status==='planned'?'Démarrer la tournée et la livraison':'Démarrer la livraison'}</button>`:'<button class="primary-btn" type="button" disabled title="La tournée associée n’est pas disponible">Tournée indisponible</button>'}<button class="secondary-btn driver-action" data-action="cancelled" data-id="${escape(o.id)}">Annuler</button>`;}
      if(o.status==='in_delivery'&&collaboratorOrders.has(o.id)){
        action=declarations.get(o.id)?.status==='pending'?'<p class="empty-state">Montant transmis · validation admin en attente.</p>':`<button class="primary-btn driver-action" data-action="delivered" data-id="${escape(o.id)}">Déclarer le montant reçu</button>`;
      } else if(o.status==='in_delivery')action=`<button class="primary-btn driver-action" data-action="delivered" data-id="${escape(o.id)}">Livrée</button><button class="secondary-btn driver-action" data-action="not_delivered" data-id="${escape(o.id)}">Non livrée</button><button class="secondary-btn driver-action" data-action="cancelled" data-id="${escape(o.id)}">Annuler</button>`;
      if(o.source_system==='collaborator')action+='<button type="button" class="secondary-btn" data-collab-chat="'+escape(o.id)+'">Contacter le collaborateur</button>';
      const items=o.order_items||[],chat=chatsByOrder.get(o.id);
      const chatPanel=chat?`<button class="secondary-btn driver-chat-toggle" type="button" data-chat-order="${escape(o.id)}">Discussion avec le client${chat.unread_count?` · ${chat.unread_count} non lu${chat.unread_count>1?'s':''}`:''}</button><div class="driver-chat-inline" data-chat-panel="${escape(o.id)}" data-order-chat-id="${escape(o.id)}" hidden></div>`:'';
      const detail=`<details class="driver-order-details"><summary>Détail de la commande</summary><div><p><strong>Statut</strong><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span></p><p><strong>Adresse</strong><span>${escape(o.address||'—')}</span></p><p><strong>${o.source_system==="collaborator"?"Déclaration":"À encaisser"}</strong><span>${driverAmountLabel(o)}</span></p><div class="driver-order-items"><strong>Articles</strong>${items.length?items.map(item=>{const unit=displayOrderUnit(item.unit);return `<p><span>${escape(displayOrderName(item.product_name))}</span><span>${escape(item.quantity)}${unit?` ${escape(unit)}`:''}</span></p>`;}).join(''):'<p>Aucun article détaillé.</p>'}</div>${o.instructions?`<p class="driver-order-instructions">Consigne : ${escape(o.instructions)}</p>`:''}${o.non_delivery_reason?`<p class="driver-order-instructions">Motif : ${escape(o.non_delivery_reason)}</p>`:''}${o.cancellation_reason?`<p class="driver-order-instructions">Annulation : ${escape(o.cancellation_reason)}</p>`:''}${chatPanel}${action?`<div class="driver-row-actions">${action}</div>`:''}</div></details>`;
      return `<tr data-hold-order="${escape(o.id)}" class="driver-order-row${o.source_system==='collaborator'?' is-collaborator':''}" data-command-bucket="${commandBucket}"><td data-label="Commande">#${escape(o.order_number)}${o.source_system==='cali29'?'<small class="muted"> · CALI29</small>':o.source_system==='collaborator'?'<small class="muted"> · Collaborateur</small>':''}</td><td data-label="Adresse">${escape(o.address||'—')}</td><td data-label="${o.source_system==='collaborator'?'Déclaration':'À encaisser'}" >${driverAmountLabel(o)}</td><td data-label="Statut et actions"><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span>${detail}</td></tr>`;
    }).join('');
    const emptyCurrent=currentRows.length?'':`<tr data-command-bucket="current" class="driver-order-empty"><td colspan="4">Aucune commande depuis la dernière clôture.</td></tr>`;
    const emptyHistory=historyRows.length?'':`<tr data-command-bucket="history" class="driver-order-empty"><td colspan="4">Aucune commande dans l’historique.</td></tr>`;
    document.getElementById('driverOrders').innerHTML=orderRowsHtml+emptyCurrent+emptyHistory;
    window.dispatchEvent(new CustomEvent('driver:orders-rendered',{detail:{current:currentRows.length,history:historyRows.length}}));
    const orderChatList=document.getElementById('driverOrderChatList'),ordersWithChat=rows.filter(order=>chatsByOrder.has(order.id));
    const openCollabPanels=new Set([...document.querySelectorAll('[data-collab-expand][aria-expanded=true]')].map(b=>b.dataset.collabExpand));
    const collaboratorChatCards=rows.filter(o=>o.source_system==='collaborator'&&(['assigned','in_delivery'].includes(o.status)||(o.status==='delivered'&&o.delivered_at&&Date.now()-new Date(o.delivered_at).getTime()<90*86400000))).map(o=>
      `<article class="driver-order-chat-card is-chat-${o.status==='delivered'?'closed':'open'} is-collaborator"><button class="driver-order-chat-trigger" type="button" data-collab-expand="${escape(o.id)}" aria-expanded="false"><span class="driver-order-chat-heading"><strong>${escape(o.customer_name||'Collaborateur')}</strong><small>${o.created_at?escape(new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium'}).format(new Date(o.created_at))):'Date indisponible'}</small></span><strong class="driver-order-chat-total">${driverAmountLabel(o)}</strong><span class="driver-order-chat-chevron" aria-hidden="true"></span></button><div class="driver-order-chat-expanded" hidden><div class="driver-order-chat-meta"><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span><p><strong>Commande collaborateur #${escape(o.order_number)}</strong></p><p><strong>Adresse</strong><span>${escape(o.address||'Adresse non renseignée')}</span></p>${collabNotices.some(m=>m.order_id===o.id)?'<small>Nouveau message</small>':''}</div><div class="driver-chat-inline" data-collab-panel="${escape(o.id)}"></div></div></article>`).join('');
    if(orderChatList)orderChatList.innerHTML=orderChatsUnavailable?'<p class="chat-admin-error">Les discussions CALI29 n’ont pas pu être chargées. Actualise la page ou reconnecte-toi.</p>':ordersWithChat.length?ordersWithChat.map(order=>{
      const chat=chatsByOrder.get(order.id),sourceLabel=order.source_system==='cali29'?'CALI29':'TOURNEO';
      const caliOrder=Array.isArray(chat.orders)?chat.orders[0]:chat.orders;
      const clientPseudo=String(caliOrder?.customer_name||chat.customer_username||chat.customer_pseudo||order.customer_name||'Client').trim();
      const chatState=chat.status==='open'?'is-chat-open':'is-chat-closed';
      const createdAt=order.created_at?new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium'}).format(new Date(order.created_at)):'Date indisponible';
      const unread=chat.unread_count?'<small>'+chat.unread_count+' message'+(chat.unread_count>1?'s':'')+' non lu'+(chat.unread_count>1?'s':'')+'</small>':'';
      return '<article class="driver-order-chat-card '+chatState+'"><button class="driver-order-chat-trigger" type="button" data-chat-order="'+escape(order.id)+'" aria-label="Discussion avec '+escape(clientPseudo)+' — commande '+sourceLabel+' #'+escape(order.order_number)+'" aria-expanded="false"><span class="driver-order-chat-heading"><strong>'+escape(clientPseudo)+'</strong><small>'+escape(createdAt)+'</small></span><strong class="driver-order-chat-total">'+driverAmountLabel(order)+'</strong><span class="driver-order-chat-chevron" aria-hidden="true"></span></button><div class="driver-order-chat-expanded" data-chat-panel="'+escape(order.id)+'" hidden><div class="driver-order-chat-meta"><span class="order-status status-'+escape(order.status)+'">'+escape(statusLabel(order.status))+'</span><p><strong>Commande '+sourceLabel+' #'+escape(order.order_number)+'</strong></p><p><strong>Adresse</strong><span>'+escape(order.address||'Adresse non renseignée')+'</span></p>'+unread+'</div><div class="driver-chat-inline" data-order-chat-id="'+escape(order.id)+'"></div></div></article>';
    }).join(''):'<p class="empty-state">Aucune discussion liée à tes commandes pour le moment.</p>';
    document.getElementById('driverTours').innerHTML=renderDriverTours(openTours,rows);
    renderDriverTourProgress(openTours,rows);
    const liveTours=openTours.filter(t=>['planned','in_progress'].includes(t.status));
    const currentTour=liveTours.length===1?liveTours[0]:null;
    if(liveTours.length>1)say('Plusieurs tournées ouvertes sont associées à ton compte. Contacte l’administration avant toute nouvelle opération.',true);
    const closureForm=document.getElementById('closureForm');if(closureForm){closureForm.hidden=!currentTour;closureForm.dataset.tourId=currentTour?.id||'';}
    const {data:stock,error:stockError}=await db.from('stock_balances').select('id,quantity_on_hand,quantity_reserved,products(name,unit)').eq('driver_id',user.id).order('updated_at',{ascending:false}).limit(300);
    if(stockError){document.getElementById('driverStock').innerHTML='<tr><td colspan="4">Stock indisponible.</td></tr>';return;}

    document.getElementById('driverStock').innerHTML=stock.length?stock.map(s=>`<tr class="driver-stock-row"><td data-label="Produit">${escape(s.products?.name||'Produit')} · ${escape(s.products?.unit||'')}</td><td data-label="En main">${escape(s.quantity_on_hand)}</td><td data-label="Réservé">${escape(s.quantity_reserved)}</td><td data-label="Disponible">${escape(Number(s.quantity_on_hand)-Number(s.quantity_reserved))}</td></tr>`).join(''):'<tr><td colspan="4">Aucun stock attribué.</td></tr>';
    const collabList=document.getElementById('driverCollabOrderChatList');
    if(collabList){collabList.innerHTML=collaboratorChatCards;collabList.closest('.driver-collab-order-chats').hidden=!collaboratorChatCards;
      for(const button of collabList.querySelectorAll('[data-collab-expand]'))if(openCollabPanels.has(button.dataset.collabExpand))button.click();
    }
  }
  document.getElementById('refreshDriver').addEventListener('click',load);
  document.getElementById('driverTours').addEventListener('click',async event=>{
    const button=event.target.closest('.start-tour');if(!button)return;
    button.disabled=true;
    const {error}=await db.rpc('start_tour',{p_tour_id:button.dataset.id});
    if(error){
      console.error('Démarrage de tournée refusé:',error);
      const {data:tour}=await db.from('tours').select('status').eq('id',button.dataset.id).maybeSingle();
      if(tour?.status==='in_progress'){say('Cette tournée est déjà démarrée.');await load();return;}
      await load();
      return say(error.message?.includes('tour_not_startable')?'Cette tournée n’est plus au statut « prévue ». Actualise la page pour voir son état actuel.':'Impossible de démarrer cette tournée. Vérifie que tu es bien le livreur qui lui est affecté et que la tournée est encore « prévue ».',true);
    }
    say('Tournée démarrée.');await load();
  });
  const actionDialog=document.getElementById('driverActionDialog'),actionForm=document.getElementById('driverActionForm');
  const closeActionDialog=()=>{actionDialog.close();pendingOrderAction=null;actionForm.reset();};
  actionDialog.querySelectorAll('[data-dismiss-driver-dialog],.driver-dialog-close').forEach(button=>button.addEventListener('click',closeActionDialog));
  document.getElementById('driverOrders').addEventListener('click',async event=>{
    const collabChat=event.target.closest('[data-collab-chat]');
    if(collabChat){
      await window.openCollaboratorOrderChat(collabChat.dataset.collabChat,'Discussion de la commande');
      await db.rpc('mark_collaborator_order_chat_read',{p_order:collabChat.dataset.collabChat});
      const {data}=await db.rpc('driver_collaborator_chat_notifications');
      collabNotices=data||[];collabUnread=collabNotices.length;updateDriverMessageBadge();return;
    }
    const actionButton=event.target.closest('.driver-action');
    if(actionButton){
      const status=actionButton.dataset.action;
      if(status==='in_delivery'){
        const {error}=await db.rpc('record_order_outcome',{p_order_id:actionButton.dataset.id,p_status:status,p_collected_amount:null,p_reason:'',p_action_id:crypto.randomUUID()});
        if(error){console.error('Démarrage de livraison refusé:',error);return say(error.message?.includes('invalid_status_transition')?'Démarre la tournée associée avant de commencer la livraison.':'Démarrage refusé : vérifie la tournée et ta connexion.',true);}
        const synced=await syncCustomerOrderStatus();
        say(synced?'Livraison démarrée. Le client et le tableau admin sont à jour.':'Livraison démarrée dans TOURNEO ; la mise à jour du compte CALI29 est en attente de reprise.');await load();return;
      }
      pendingOrderAction={id:actionButton.dataset.id,status,source:bellOrders.find(o=>o.id===actionButton.dataset.id)?.source_system};
      document.getElementById('driverActionFeedback').hidden=true;
      const needsAmount=status==='delivered',needsReason=['not_delivered','cancelled'].includes(status);
      document.getElementById('driverActionTitle').textContent=status==='delivered'?'Confirmer la livraison':status==='cancelled'?'Annuler cette commande':'Signaler une non-livraison';
      document.getElementById('driverActionDescription').textContent=needsAmount?'Indique le montant reçu.':needsReason?'Un motif est obligatoire et sera visible par l’administration.':'Confirmer le changement de statut.';
      if(needsAmount&&collaboratorOrders.has(actionButton.dataset.id)){
        document.getElementById('driverActionTitle').textContent='Déclarer le paiement de '+(bellOrders.find(o=>o.id===actionButton.dataset.id)?.customer_name||'du collaborateur');
        document.getElementById('driverActionDescription').textContent='Saisis la somme remise au livreur par le collaborateur. Après validation admin, elle réduira sa dette et alimentera la caisse du livreur.';
      }
      document.getElementById('driverAmountField').hidden=!needsAmount;
      document.getElementById('driverAmountField').querySelector('input').required=needsAmount;
      document.getElementById('driverReasonField').hidden=!needsReason;
      document.getElementById('driverReasonField').querySelector('select').required=needsReason;
      document.getElementById('driverCommentField').hidden=!needsReason;
      actionDialog.showModal();return;
    }
    const chatButton=event.target.closest('.driver-chat-toggle');if(chatButton)await openOrderChat(chatButton);
  });
  const handleOrderChatListClick=async event=>{
    const expand=event.target.closest('[data-collab-expand]');
    if(expand){
      const card=expand.closest('.driver-order-chat-card'),panel=card.querySelector('.driver-order-chat-expanded'),opening=panel.hidden;
      panel.hidden=!opening;expand.setAttribute('aria-expanded',String(opening));
      const content=panel.querySelector('[data-collab-panel]');
      if(opening){
        window.mountCollaboratorInlineChat(content,expand.dataset.collabExpand,async()=>{
          await db.rpc('mark_collaborator_order_chat_read',{p_order:expand.dataset.collabExpand});
          const {data}=await db.rpc('driver_collaborator_chat_notifications');collabNotices=data||[];collabUnread=collabNotices.length;updateDriverMessageBadge();
        });
      }else window.unmountCollaboratorInlineChat(content);
      return;
    }
    const cb=event.target.closest('[data-collab-chat]');
    if(cb){await window.openCollaboratorOrderChat(cb.dataset.collabChat,'Discussion de la commande');
      await db.rpc('mark_collaborator_order_chat_read',{p_order:cb.dataset.collabChat});
      const {data}=await db.rpc('driver_collaborator_chat_notifications');collabNotices=data||[];collabUnread=collabNotices.length;updateDriverMessageBadge();return;}
    const chatButton=event.target.closest('.driver-chat-toggle,.driver-order-chat-trigger');if(chatButton)openOrderChat(chatButton);};
  document.getElementById('driverOrderChatList')?.addEventListener('click',handleOrderChatListClick);
  document.getElementById('driverCollabOrderChatList')?.addEventListener('click',handleOrderChatListClick);
  const submitOrderChat=async event=>{
    const chatForm=event.target.closest('.driver-chat-form');if(chatForm){
      event.preventDefault();const panel=chatForm.closest('[data-order-chat-id]'),orderId=panel?.dataset.orderChatId;
      const formData=new FormData(chatForm),message=formData.get('message')?.toString().trim()||'',file=formData.get('image');if(!message&&!file?.size)return;
      const sendButton=chatForm.querySelector('button[type="submit"]');sendButton.disabled=true;
      try{
        if(file?.size){const image=await window.tourneoChatImagePayload(file);await chatRequest({action:'send_attachment',tourneo_order_id:orderId,message,...image});}
        else await chatRequest({action:'send',tourneo_order_id:orderId,message});
        await chatRequest({action:'read',tourneo_order_id:orderId});
        const {chat,messages=[]}=await chatRequest({action:'messages',tourneo_order_id:orderId});
        renderDriverChat(panel,chat,messages);panel.querySelector('.driver-chat-form textarea')?.focus({preventScroll:true});
      }catch(error){say(chatErrorLabel(error),true);sendButton.disabled=false;}return;
    }
  };
  document.getElementById('driverOrders').addEventListener('submit',submitOrderChat);
  document.getElementById('driverOrderChatList')?.addEventListener('submit',submitOrderChat);
  actionForm.addEventListener('submit',async event=>{
    event.preventDefault();if(!pendingOrderAction)return;
    const data=new FormData(actionForm),selectedReason=String(data.get('reason')||''),comment=String(data.get('comment')||'').trim();
    if(selectedReason==='Autre'&&!comment)return say('Précise le motif choisi « Autre ».',true);
    const reason=selectedReason==='Autre'?comment:comment?`${selectedReason} — ${comment}`:selectedReason;
    const amount=pendingOrderAction.status==='delivered'?Number(String(data.get('amount')).replace(',','.')):null;
    const feedback=document.getElementById('driverActionFeedback');
    const formError=message=>{feedback.textContent=message;feedback.hidden=false;
    feedback.tabIndex=-1;feedback.focus({preventScroll:true});feedback.scrollIntoView({block:'center',behavior:'instant'});};
    if(amount!==null&&(!Number.isFinite(amount)||amount<0))return formError('Saisis un montant encaissé valide.');
    const isCollaborator=pendingOrderAction.source==='collaborator'&&pendingOrderAction.status==='delivered';
    const submit=actionForm.querySelector('[type=submit]');submit.disabled=true;
    let error;
    try{
      ({error}=isCollaborator
        ?await db.rpc('driver_declare_collaborator_delivery',{p_order:pendingOrderAction.id,p_amount_cents:Math.round(amount*100)})
        :await db.rpc('record_order_outcome',{p_order_id:pendingOrderAction.id,p_status:pendingOrderAction.status,p_collected_amount:amount,p_reason:reason,p_action_id:crypto.randomUUID()}));
    }catch(e){error=e;}finally{submit.disabled=false;}
    if(error){
      console.error(error);
      const labels={invalid_amount:'Saisis un montant positif inférieur ou égal à la dette du collaborateur.',order_not_available:'La commande doit être en livraison et affectée à ton compte.',declaration_already_pending:'Une déclaration est déjà en attente de validation admin.',active_user_required:'Reconnecte-toi pour déclarer le paiement.',delivery_reason_required:'Le motif est obligatoire.'};
      return formError(labels[error.message]||('Envoi impossible'+(error.code?' ('+error.code+')':'')+' : '+(error.message||'connexion interrompue')));
    }
    const completedStatus=pendingOrderAction.status;closeActionDialog();
    if(isCollaborator){say('Montant transmis à l’administration pour validation.');await load();return;}
    const synced=await syncCustomerOrderStatus();
    const syncNote=synced?'':' La synchronisation du compte CALI29 est en attente de reprise.';
    say((completedStatus==='delivered'?'Livraison enregistrée. L’encaissement et le stock ont été mis à jour.':completedStatus==='not_delivered'?'Non-livraison enregistrée et motif transmis à l’administration.':completedStatus==='cancelled'?'Annulation enregistrée et motif transmis à l’administration.':'Statut mis à jour.')+syncNote);await load();
  });
  await load();await loadInternalChats();
  window.setInterval(()=>{if(document.visibilityState==='visible'){void load();void loadInternalChats();if(selectedInternalChatId)void refreshInternalChatMessages(selectedInternalChatId);}},30000);
  window.tourneoRealtime(db,topic=>{
    return db.channel(topic).on('postgres_changes',{event:'*',schema:'public',table:'orders',filter:`assigned_driver_id=eq.${user.id}`},load)
    .on('postgres_changes',{event:'*',schema:'public',table:'stock_balances',filter:`driver_id=eq.${user.id}`},load)
    .on('postgres_changes',{event:'*',schema:'public',table:'tours',filter:`driver_id=eq.${user.id}`},load)
    .on('postgres_changes',{event:'*',schema:'public',table:'driver_payroll_entries',filter:`driver_id=eq.${user.id}`},()=>{void loadMyPayroll();void loadMyCash();})
    .on('postgres_changes',{event:'*',schema:'public',table:'internal_chats'},async payload=>{
      const previous=internalChats.find(chat=>chat.id===selectedInternalChatId)?.status;await loadInternalChats();
      const current=internalChats.find(chat=>chat.id===selectedInternalChatId)?.status;
      if(selectedInternalChatId&&previous&&current&&previous!==current)await showInternalChat(selectedInternalChatId);
    })
    .on('postgres_changes',{event:'*',schema:'public',table:'internal_chat_messages'},async payload=>{
      await loadInternalChats();if(selectedInternalChatId&&payload.new?.chat_id===selectedInternalChatId)await refreshInternalChatMessages(selectedInternalChatId);
    });
  });
});
