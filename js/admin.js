document.addEventListener('DOMContentLoaded', async () => {
  const db = window.tourneoSupabase;
  const alertBox = document.getElementById('adminAlert');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const displayOrderUnit = value => {
    const raw=String(value??'').trim();
    const measure=String.raw`(?:\d+(?:[.,]\d+)?\s*)?(?:g|gr|grammes?|kg|mg|ml|cl|l|u|unité|unités|pièce|pièces)`;
    if(new RegExp(`^${measure}$`,'iu').test(raw))return raw;
    return raw.match(new RegExp(`(?:—|–|-)\\s*(${measure})\\s*$`,'iu'))?.[1]?.trim()||'';
  };
  const displayOrderName = value => String(value??'').trim().replace(/\s+\((?:description\b|découvrez\b)[\s\S]*\)\s*$/iu,'').trim();
  const caliStockQuantity = item => {
    const stock=Number(item?.stock_quantity);
    if(Number.isFinite(stock)&&stock>0)return stock;
    const raw=String(item?.unit??'');
    const grams=raw.match(/(\d+(?:[.,]\d+)?)\s*g\s*$/i);
    return grams?Number(grams[1].replace(',','.'))*(Number(item?.quantity)||1):(Number(item?.quantity)||0);
  };
  const caliUnitPrice = item => {
    const stockQuantity=caliStockQuantity(item);
    return stockQuantity>0?Number(item?.unit_price||0)*(Number(item?.quantity)||1)/stockQuantity:Number(item?.unit_price||0);
  };
  const euros = value => new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format((Number(value)||0)/100);
  const date = value => new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value));
  const say = (message, bad=false) => window.tourneoFeedback.show(alertBox,message,bad);
  let productCatalog=[], driversCache=[], toursCache=[], tourOrdersCache=new Map(), ordersCache=[], caliOrdersCache=[], stockRows=[], stockChart=null;
  let knownCaliOrderReferences=null;
  let caliStockReconcileAttempted=false;
  let salesChart=null;
  const assignmentForm=document.getElementById('assignForm');
  let assignmentDraftActive=false;
  if (!db) return say('Supabase ne démarre pas. Vérifie la configuration et recharge.', true);

  const { data: sessionData } = await db.auth.getSession();
  const user = sessionData.session?.user;
  if (!user) return location.replace('index.html');
  const { data: profile, error: profileError } = await db.from('profiles').select('full_name,role,active').eq('id',user.id).maybeSingle();
  if(profileError){document.body.insertAdjacentHTML('afterbegin','<p role="alert" style="padding:16px;background:#28213e;color:white">Vérification du compte indisponible. Vérifie ta connexion puis recharge la page.</p>');return;}
  if (profileError || !profile?.active || profile.role !== 'admin') {
    await window.tourneoPush?.disable().catch(()=>{});await db.auth.signOut({scope:'local'});
    return location.replace('index.html');
  }
  document.getElementById('adminName').textContent = profile.full_name || user.email;
  document.getElementById('adminLogout').addEventListener('click', async () => { await window.tourneoPush?.disable().catch(()=>{});await db.auth.signOut({scope:'local'}); location.replace('index.html'); });

  let sessionRefreshInFlight=null;
  const refreshAuthSession=()=>{
    if(!sessionRefreshInFlight){
      sessionRefreshInFlight=db.auth.refreshSession().then(({data,error})=>{
        if(error||!data.session)throw new Error('session_refresh_failed');
        return data.session;
      }).finally(()=>{sessionRefreshInFlight=null;});
    }
    return sessionRefreshInFlight;
  };
  const currentAuthSession=async(forceRefresh=false)=>{
    const {data,error}=await db.auth.getSession();
    if(error)throw error;
    let session=data.session;
    if(!session)throw new Error('session_expired');
    if(forceRefresh||(session.expires_at&&session.expires_at*1000<=Date.now()+60_000))session=await refreshAuthSession();
    return session;
  };

  let caliChats = [], selectedCaliChatOrder = null, selectedCaliChatStatus = null;
  const caliChatRequest = async payload => {
    const send=async token=>{
      const response=await fetch(window.TOURNEO_CONFIG.cali29ChatBridgeUrl,{
        method:'POST',
        headers:{'Content-Type':'application/json',apikey:window.TOURNEO_CONFIG.cali29PublishableKey,Authorization:`Bearer ${token}`},
        body:JSON.stringify(payload)
      });
      const responseText=await response.text();
      let result={};
      try{result=responseText?JSON.parse(responseText):{};}catch{result={raw:responseText};}
      return {response,responseText,result};
    };
    let session=await currentAuthSession();
    let {response,responseText,result}=await send(session.access_token);
    if(response.status===401&&result.error==='invalid_tourneo_session'){
      session=await currentAuthSession(true);
      ({response,responseText,result}=await send(session.access_token));
    }
    if (!response.ok) {
      // Ne jamais journaliser les en-têtes (jeton de session / clé publique).
      console.error('CALI29 chat HTTP error:', { status: response.status, body: responseText });
      const error = new Error(result.error || result.code || result.message || `bridge_http_${response.status}`);
      error.status = response.status;
      throw error;
    }
    return result;
  };

  const chatErrorLabel = error => ({
    connected_customer_required: 'Cette commande n’est pas liée à un compte client CALI29.',
    order_already_closed: 'La commande est déjà terminée.',
    chat_already_closed: 'Cette discussion est déjà terminée.',
    bridge_unauthorized: 'Supabase refuse l’appel au pont (401). Vérifie le déploiement avec verify_jwt=false et les secrets du pont.',
    tourneo_orders_unavailable: 'Le pont ne peut pas lire les commandes liées dans TOURNEO. Applique d’abord la migration 008.',
    invalid_tourneo_session: 'La session TOURNEO est refusée par le pont CALI29. Elle a été renouvelée puis retestée ; si l’erreur persiste après reconnexion, la clé publique TOURNEO configurée dans les secrets CALI29 devra être vérifiée.',
    invalid_attachment: 'Photo invalide. Choisis une image JPG, PNG ou WEBP.',
    attachment_too_large: 'Photo trop volumineuse malgré la compression. Choisis une image plus légère.',
    attachment_upload_failed: 'La photo n’a pas pu être stockée. Réessaie.'
  })[error.message] || (error.photo && error.message) || 'La discussion CALI29 est indisponible. Vérifie le déploiement du pont Supabase.';

  let clientListRevision = 0;
  async function listCollaboratorOrders() {
    const cutoff = new Date(Date.now() - 90 * 86400000).toISOString();
    const { data, error } = await db.from('orders')
      .select('id,order_number,customer_name,status,created_at')
      .eq('source_system','collaborator').not('collaborator_request_id','is',null)
      .or('status.in.(assigned,in_delivery),and(status.eq.delivered,delivered_at.gt.' + cutoff + ')')
      .order('created_at',{ascending:false});
    if (error) throw error;
    return data || [];
  }

  document.getElementById('adminChatList').addEventListener('click', event => {
    const button = event.target.closest('[data-collab-order]');
    if (!button) return;
    window.tourneoUserId = user.id;
    window.openCollaboratorOrderChat(button.dataset.collabOrder, button.getAttribute('aria-label'));
  });

  async function loadCaliChats() {
    const revision = ++clientListRevision;
    const collaborators = listCollaboratorOrders().catch(() => null);
    const container = document.getElementById('adminChatList');
    try {
      const { chats = [] } = await caliChatRequest({ action: 'list' });
      if (revision !== clientListRevision) return false;
      caliChats = chats;
      const unreadTotal = chats.reduce((total, chat) => total + Math.max(0, Number(chat.unread_count) || 0), 0);
      customerUnread=unreadTotal;renderMessageBadge();
      const list = document.getElementById('adminChatList');
      list.innerHTML = chats.length ? chats.map(chat => {
        const status = chat.status === 'open'
          ? { label: 'Ouverte', className: 'is-open' }
          : chat.close_reason === 'delivered'
            ? { label: 'Livrée', className: 'is-delivered' }
            : chat.close_reason === 'cancelled'
              ? { label: 'Annulée', className: 'is-cancelled' }
              : { label: 'Clôturée', className: 'is-closed' };
        const orderRef = chat.orders?.order_number || chat.tourneo_order_reference || 'CALI29';
        return `<div class="chat-admin-row"><button type="button" class="chat-admin-item ${status.className}${chat.tourneo_order_id === selectedCaliChatOrder ? ' is-selected' : ''}" data-chat-order="${escape(chat.tourneo_order_id)}"><span class="chat-admin-item-heading"><strong>Commande #${escape(orderRef)}</strong><span class="chat-status-chip ${status.className}">${status.label}</span></span><small>${escape(chat.orders?.customer_name || 'Client connecté')}</small></button>${recapLink(chat.tourneo_order_id,"Fiche")}<button type="button" class="chat-admin-delete" data-chat-delete="${escape(chat.tourneo_order_id)}" aria-label="Supprimer la discussion de la commande ${escape(orderRef)}" title="Supprimer la discussion">×</button></div>`;
      }).join('') : '<p class="empty-state">Aucune discussion. Ouvre un chat depuis une commande CALI29.</p>';
      return true;
    } catch (error) {
      if (revision !== clientListRevision) return false;
      console.error('Discussions CALI29:', error);
      document.getElementById('adminChatList').innerHTML = `<p class="chat-admin-error">${escape(chatErrorLabel(error))}</p>`;
      return false;
    } finally {
      const rows = await collaborators;
      if (revision === clientListRevision) {
        if (!rows) container.insertAdjacentHTML('beforeend','<p role="status">Discussions collaborateurs indisponibles.</p>');
        else if (rows.length) {
          container.querySelector('.empty-state')?.remove();
          for (const order of [...rows.filter(o=>o.status!=='delivered').reverse(), ...rows.filter(o=>o.status==='delivered')]) {
            const closed = order.status === 'delivered';
            const name = escape(order.customer_name || 'Collaborateur');
            const ref = escape(String(order.order_number || order.id.slice(0,8)));
            const card = `<div class="chat-admin-row recap-collab"><button type="button" class="chat-admin-item ${closed?'is-delivered':'is-open'}" data-collab-order="${escape(order.id)}" aria-label="Commande #${ref} · ${name}"><span class="chat-admin-item-heading"><strong>Commande #${ref}</strong><span class="chat-status-chip">${closed?'Livrée':'Ouverte'}</span></span><small>${name} · Collaborateur</small></button>${recapLink(order.id,"Fiche")}</div>`;
            container.insertAdjacentHTML(closed?'beforeend':'afterbegin',card);
          }
        }
      }
    }
  }

  async function showAdminChat(orderId) {
    selectedCaliChatOrder = orderId;
    selectedCaliChatStatus = null;
    const thread = document.getElementById('adminChatThread');
    thread.innerHTML = '<p class="empty-state">Chargement de la discussion…</p>';
    try {
      const { chat, messages = [] } = await caliChatRequest({ action: 'read', tourneo_order_id: orderId });
      selectedCaliChatStatus = chat.status;
      const state = chat.status === 'open'
        ? { label: 'Discussion ouverte', className: 'is-open' }
        : chat.close_reason === 'delivered'
          ? { label: 'Commande livrée', className: 'is-delivered' }
          : chat.close_reason === 'cancelled'
            ? { label: 'Commande annulée', className: 'is-cancelled' }
            : { label: 'Discussion clôturée', className: 'is-closed' };
      thread.innerHTML = `<header class="chat-admin-thread-head"><div>${recapLink(orderId,'Commande #'+(chat.orders?.order_number||chat.tourneo_order_reference||''))}<span class="chat-status-chip ${state.className}">${state.label}</span></div></header><div class="chat-admin-messages">${messages.length ? messages.map(message => `<article class="chat-admin-message ${message.sender_role === 'admin' ? 'is-own' : ''}" data-chat-message-id="${escape(message.id)}"><strong>${escape(message.sender_name || message.sender_role)}</strong><small>${date(message.created_at)}</small>${message.attachment_url ? `<a class="chat-image-link" href="${escape(message.attachment_url)}" target="_blank" rel="noopener"><img class="chat-attachment" src="${escape(message.attachment_url)}" alt="Photo envoyée dans la discussion" loading="lazy"></a>` : ''}<p>${escape(message.body)}</p>${message.sender_role===('admin')?window.chatReceipt?.('cali-bridge',message.id,message.read_at)||'':''}</article>`).join('') : '<p class="empty-state">Aucun message pour le moment.</p>'}</div>${chat.status === 'open' ? '<form class="chat-admin-form" id="adminChatForm"><textarea name="message" maxlength="500" placeholder="Écrire au client et au livreur…"></textarea><label class="chat-attachment-picker">Ajouter une photo<input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif" capture="environment"></label><button class="primary-btn" type="submit">Envoyer</button></form>' : ''}`;
      const messageBox = thread.querySelector('.chat-admin-messages');
      if (messageBox) messageBox.scrollTop = messageBox.scrollHeight;
      document.getElementById('adminChatForm')?.addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget, formData = new FormData(form), message = String(formData.get('message') || '').trim(), file = formData.get('image');
        if (!message && !file?.size) return;
        const button = form.querySelector('button'); button.disabled = true;
        try {
          if (file?.size) { const image = await window.tourneoChatImagePayload(file); await caliChatRequest({ action: 'send_attachment', tourneo_order_id: orderId, message, ...image }); }
          else await caliChatRequest({ action: 'send', tourneo_order_id: orderId, message });
          form.elements.message.value = ''; form.elements.image.value = '';
          await refreshCaliAdminChatMessages(orderId);
          button.disabled = false;
        }
        catch (error) { say(chatErrorLabel(error), true); button.disabled = false; }
      });
      document.querySelectorAll('[data-chat-order]').forEach(button => button.classList.toggle('is-selected', button.dataset.chatOrder === orderId));
    } catch (error) { thread.innerHTML = `<p class="chat-admin-error">${escape(chatErrorLabel(error))}</p>`; }
  }

  async function refreshCaliAdminChatMessages(orderId) {
    if (selectedCaliChatOrder !== orderId || document.visibilityState !== 'visible') return;
    const previous = document.querySelector('#adminChatThread .chat-admin-messages');
    if (!previous) return;
    try {
      const { chat, messages = [] } = await caliChatRequest({ action: 'read', tourneo_order_id: orderId });
      if (selectedCaliChatOrder !== orderId) return;
      selectedCaliChatStatus = chat.status;
      // Recréer le fil une seule fois si une conversation ouverte vient d'être clôturée.
      // Une conversation déjà clôturée n'a plus de formulaire et doit rester stable.
      if (chat.status !== 'open' && document.getElementById('adminChatForm')) { await showAdminChat(orderId); return; }
      const nearBottom = previous.scrollHeight - previous.scrollTop - previous.clientHeight < 48;
      const box = document.createElement('div'); box.className = 'chat-admin-messages';
      box.innerHTML = messages.length ? messages.map(message => `<article class="chat-admin-message ${message.sender_role === 'admin' ? 'is-own' : ''}" data-chat-message-id="${escape(message.id)}"><strong>${escape(message.sender_name || message.sender_role)}</strong><small>${date(message.created_at)}</small>${message.attachment_url ? `<a class="chat-image-link" href="${escape(message.attachment_url)}" target="_blank" rel="noopener"><img class="chat-attachment" src="${escape(message.attachment_url)}" alt="Photo envoyée dans la discussion" loading="lazy"></a>` : ''}<p>${escape(message.body)}</p>${message.sender_role===('admin')?window.chatReceipt?.('cali-bridge',message.id,message.read_at)||'':''}</article>`).join('') : '<p class="empty-state">Aucun message pour le moment.</p>';
      for(const node of box.querySelectorAll(".chat-receipt")){
        const id=node.closest("[data-chat-message-id]")?.dataset.chatMessageId;
        const old=previous.querySelector('[data-chat-message-id="'+id+'"] .chat-receipt');
        if(old){old.textContent=node.textContent;old.className=node.className;}
      }
      const currentIds = new Set([...previous.querySelectorAll('[data-chat-message-id]')].map(node => node.dataset.chatMessageId));
      const nextIds = new Set(messages.map(message => String(message.id)));
      const removed = [...currentIds].some(id => !nextIds.has(id));
      const added = [...box.querySelectorAll('[data-chat-message-id]')].filter(node => !currentIds.has(node.dataset.chatMessageId));
      if (removed) previous.replaceChildren(...box.childNodes);
      else if (added.length) {
        previous.querySelector('.empty-state')?.remove();
        added.forEach(node => previous.appendChild(node));
      }
      if ((removed || added.length) && nearBottom) previous.scrollTop = previous.scrollHeight;
    } catch (error) { console.warn('Actualisation des messages CALI29 différée:', error); }
  }

  document.getElementById('adminChatList').addEventListener('click', event => {
    const deleteButton = event.target.closest('[data-chat-delete]');
    if (deleteButton) {
      const chat = caliChats.find(item => item.tourneo_order_id === deleteButton.dataset.chatDelete);
      if (!chat) return;
      const reference = chat.orders?.order_number || chat.tourneo_order_reference || 'CALI29';
      openAdminWorkflow({type:'delete_chat',id:chat.tourneo_order_id,title:'Supprimer cette discussion ?',
        description:`La discussion de la commande #${reference} sera masquée immédiatement. Les messages et photos suivront la conservation prévue de 90 jours. La commande restera intacte.`,
        noteHidden:true,confirmLabel:'Supprimer la discussion'});
      return;
    }
    const button = event.target.closest('[data-chat-order]');
    if (button) showAdminChat(button.dataset.chatOrder);
  });
  document.getElementById('refreshChats').addEventListener('click', async () => { await loadCaliChats(); if (selectedCaliChatOrder) await showAdminChat(selectedCaliChatOrder); });
  window.setInterval(() => {
    // Une discussion clôturée est un historique immuable : aucun polling.
    // Le statut explicite évite de dépendre d’un élément de formulaire dans le DOM.
    if (selectedCaliChatOrder && selectedCaliChatStatus === 'open' && document.visibilityState === 'visible' && document.getElementById('adminChatForm')) {
      void refreshCaliAdminChatMessages(selectedCaliChatOrder);
    }
  }, 8000);

  let internalContacts=[],internalChats=[],selectedInternalChatId=null;
  const internalBucket='internal-chat-attachments';
  async function loadInternalContacts(){
    const box=document.getElementById('internalChatContacts');if(!box)return;
    const {data,error}=await db.from('profiles').select('id,full_name,username,role,active').eq('active',true).neq('id',user.id).order('full_name').limit(300);
    if(error){box.innerHTML='<p class="chat-admin-error">Lecture des collaborateurs impossible.</p>';return;}
    internalContacts=data||[];renderInternalContacts();
  }
  function renderInternalContacts(){
    const box=document.getElementById('internalChatContacts');if(!box)return;
    const q=(document.getElementById('internalChatSearch')?.value||'').trim().toLocaleLowerCase('fr');
    const rows=internalContacts.filter(c=>`${c.full_name} ${c.username||''} ${c.role}`.toLocaleLowerCase('fr').includes(q));
    box.innerHTML=rows.length?rows.map(c=>`<button class="internal-chat-item" type="button" data-internal-contact="${escape(c.id)}"><strong>${escape(c.full_name)}</strong><small>${c.role==='admin'?'Administration':c.role==='collaborator'?'Collaborateur':'Livreur'}${c.username?` · @${escape(c.username)}`:''}</small></button>`).join(''):'<p class="empty-state">Aucun collaborateur correspondant.</p>';
  }
  async function updateInternalUnread(){
    const {data,error}=await db.rpc('internal_chat_unread_count');
    if(error)return;
    internalUnread=Number(data)||0;renderMessageBadge();
  }
  let internalUnread=0,customerUnread=0;
  function publishBellSnapshot(){
    const orders=[...ordersCache.filter(o=>o.source_system==='tourneo'&&o.status==='pending').map(o=>({id:'order:'+o.id,title:'Commande TOURNEO · #'+o.order_number,body:'À traiter · '+(o.address||''),date:o.created_at,target:'orders',view:'all'})),
      ...caliOrdersCache.filter(o=>(o.workflow_status||'pending')==='pending').map(o=>({id:'cali:'+o.id,title:'Commande CALI29 · '+o.external_reference,body:'En attente de validation',date:o.received_at,target:'orders',view:'cali29'}))];
    document.dispatchEvent(new CustomEvent('tourneo:admin-bell-snapshot',{detail:{orders,messages:internalUnread+customerUnread}}));
  }
  function renderMessageBadge(){
    const count=internalUnread+customerUnread;
    publishBellSnapshot();
    document.querySelectorAll('[data-chat-unread-badge]').forEach(b=>{b.textContent=count>99?'99+':String(count);b.hidden=!count;b.setAttribute('aria-label',count+' messages non lus');});
  }
  async function loadInternalChats(){
    void updateInternalUnread();
    const box=document.getElementById('internalChatList');if(!box)return;
    const {data,error}=await db.from('internal_chats').select('id,participant_a,participant_b,participant_a_name,participant_b_name,status,opened_by,created_at,updated_at,closed_at').or(`participant_a.eq.${user.id},participant_b.eq.${user.id}`).order('updated_at',{ascending:false}).limit(150);
    if(error){box.innerHTML='<p class="chat-admin-error">Messagerie interne indisponible. Applique la migration TOURNEO correspondante.</p>';return;}
    internalChats=data||[];renderInternalChatList();
  }
  function internalOtherName(chat){return chat.participant_a===user.id?chat.participant_b_name:chat.participant_a_name;}
  function renderInternalChatList(){
    const box=document.getElementById('internalChatList');if(!box)return;
    box.innerHTML=internalChats.length?internalChats.map(c=>`<button class="internal-chat-item${c.id===selectedInternalChatId?' is-selected':''}" type="button" data-internal-chat="${escape(c.id)}"><strong>${escape(internalOtherName(c))}</strong><small>${c.status==='open'?'Discussion ouverte':'Terminée · 90 jours'} · ${date(c.updated_at)}</small></button>`).join(''):'<p class="empty-state">Aucune discussion. Recherche un collaborateur pour démarrer.</p>';
  }
  async function startInternalChat(recipientId){
    const {data:chatId,error}=await db.rpc('start_internal_chat',{p_recipient_id:recipientId});
    if(error){console.error('Internal chat start failed:',error);say('Impossible de démarrer la discussion. Vérifie que le compte collaborateur est actif et que la migration est appliquée.',true);return;}
    await loadInternalChats();
    document.querySelector('[data-tab-target="chats"]')?.click();
    document.querySelector('[data-chat-view-target="internal"]')?.click();
    await showInternalChat(chatId);
  }
  async function showInternalChat(chatId){
    void db.rpc('mark_internal_chat_read',{p_chat:chatId}).then(()=>updateInternalUnread());
    selectedInternalChatId=chatId;renderInternalChatList();
    const thread=document.getElementById('internalChatThread');thread.innerHTML='<p class="internal-chat-empty">Chargement…</p>';
    const chat=internalChats.find(c=>c.id===chatId);if(!chat){thread.innerHTML='<p class="internal-chat-empty">Discussion introuvable.</p>';return;}
    const {data:messages,error}=await db.from('internal_chat_messages').select('id,sender_id,sender_name,body,attachment_path,created_at').eq('chat_id',chatId).order('created_at',{ascending:true}).limit(500);
    if(error){thread.innerHTML='<p class="chat-admin-error">Lecture des messages impossible.</p>';return;}
    const rows=messages||[];
    const paths=rows.filter(m=>m.attachment_path).map(m=>m.attachment_path);
    const signed=paths.length?(await db.storage.from(internalBucket).createSignedUrls(paths,3600)).data||[]:[];
    const urls=new Map(signed.map(x=>[x.path,x.signedUrl]));
    thread.innerHTML=`<header class="internal-chat-thread-head"><div><strong>${escape(internalOtherName(chat))}</strong><small>${chat.status==='open'?'Conversation interne ouverte':'Clôturée · historique disponible 90 jours'}</small></div>${profile.role==='admin'&&chat.status==='open'?'<button class="secondary-btn" type="button" data-internal-close>Clôturer</button>':''}</header><div class="internal-chat-messages">${rows.length?rows.map(m=>`<article class="internal-chat-message ${m.sender_id===user.id?'is-own':''}"><strong>${escape(m.sender_name)}</strong><small>${date(m.created_at)}</small>${m.attachment_path&&urls.get(m.attachment_path)?`<a class="chat-image-link" href="${escape(urls.get(m.attachment_path))}" target="_blank" rel="noopener"><img class="chat-attachment" src="${escape(urls.get(m.attachment_path))}" alt="Photo partagée" loading="lazy"></a>`:''}<p>${escape(m.body)}</p>${m.sender_id===user.id?window.chatReceipt?.('internal',m.id)||'':''}</article>`).join(''):'<p class="internal-chat-empty">Aucun message pour le moment.</p>'}</div>${chat.status==='open'?'<form class="internal-chat-form"><textarea name="message" rows="2" maxlength="500" placeholder="Écrire un message…"></textarea><label class="chat-attachment-picker">Ajouter une photo<input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif" capture="environment"></label><button class="primary-btn" type="submit">Envoyer</button></form>':'<p class="empty-state">Discussion clôturée. Les messages et photos seront supprimés automatiquement après 90 jours.</p>'}`;
    const messageBox=thread.querySelector('.internal-chat-messages');if(messageBox)messageBox.scrollTop=messageBox.scrollHeight;
  }
  async function refreshInternalChatMessages(chatId){
    if(selectedInternalChatId!==chatId)return;
    const thread=document.getElementById('internalChatThread'),previous=thread?.querySelector('.internal-chat-messages');if(!previous)return;
    const {data:rows,error}=await db.from('internal_chat_messages').select('id,sender_id,sender_name,body,attachment_path,created_at').eq('chat_id',chatId).order('created_at',{ascending:true}).limit(500);
    if(error)return;
    if(!document.hidden && previous.getClientRects().length)void db.rpc('mark_internal_chat_read',{p_chat:chatId});
    const paths=(rows||[]).filter(m=>m.attachment_path).map(m=>m.attachment_path),signed=paths.length?(await db.storage.from(internalBucket).createSignedUrls(paths,3600)).data||[]:[],urls=new Map(signed.map(x=>[x.path,x.signedUrl]));
    const nearBottom=previous.scrollHeight-previous.scrollTop-previous.clientHeight<48,box=document.createElement('div');box.className='internal-chat-messages';
    box.innerHTML=(rows||[]).length?(rows||[]).map(m=>`<article class="internal-chat-message ${m.sender_id===user.id?'is-own':''}"><strong>${escape(m.sender_name)}</strong><small>${date(m.created_at)}</small>${m.attachment_path&&urls.get(m.attachment_path)?`<a class="chat-image-link" href="${escape(urls.get(m.attachment_path))}" target="_blank" rel="noopener"><img class="chat-attachment" src="${escape(urls.get(m.attachment_path))}" alt="Photo partagée" loading="lazy"></a>`:''}<p>${escape(m.body)}</p>${m.sender_id===user.id?window.chatReceipt?.('internal',m.id)||'':''}</article>`).join(''):'<p class="internal-chat-empty">Aucun message pour le moment.</p>';
    previous.replaceWith(box);if(nearBottom)box.scrollTop=box.scrollHeight;
  }
  document.addEventListener('tourneo:collab-chat',event=>void startInternalChat(event.detail));
  document.getElementById('internalChatSearch')?.addEventListener('input',renderInternalContacts);
  document.getElementById('internalChatContacts')?.addEventListener('click',event=>{const b=event.target.closest('[data-internal-contact]');if(b)startInternalChat(b.dataset.internalContact);});
  document.getElementById('internalChatList')?.addEventListener('click',event=>{const b=event.target.closest('[data-internal-chat]');if(b)showInternalChat(b.dataset.internalChat);});
  document.getElementById('refreshInternalChats')?.addEventListener('click',async()=>{await Promise.all([loadInternalContacts(),loadInternalChats()]);if(selectedInternalChatId)await showInternalChat(selectedInternalChatId);});
  document.getElementById('internalChatThread')?.addEventListener('click',async event=>{
    if(!event.target.closest('[data-internal-close]'))return;
    const {error}=await db.rpc('close_internal_chat',{p_chat_id:selectedInternalChatId});
    if(error){say('Clôture de la discussion impossible.',true);return;}
    await loadInternalChats();await showInternalChat(selectedInternalChatId);say('Discussion clôturée. Elle sera supprimée après 90 jours.');
  });
  document.getElementById('internalChatThread')?.addEventListener('submit',async event=>{
    const form=event.target.closest('.internal-chat-form');if(!form)return;event.preventDefault();
    const values=new FormData(form),body=String(values.get('message')||'').trim(),file=values.get('image');if(!body&&!file?.size)return;
    const button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      if(file?.size){const blob=await window.tourneoCompressChatImage(file),path=`${selectedInternalChatId}/${crypto.randomUUID()}.jpg`;
        const {error:uploadError}=await db.storage.from(internalBucket).upload(path,blob,{contentType:blob.type,upsert:false});if(uploadError)throw uploadError;
        const {error}=await db.rpc('send_internal_chat_attachment',{p_chat_id:selectedInternalChatId,p_path:path,p_body:body});if(error)throw error;
      }else{const {error}=await db.rpc('send_internal_chat_message',{p_chat_id:selectedInternalChatId,p_body:body});if(error)throw error;}
      form.elements.message.value='';form.elements.image.value='';await loadInternalChats();await refreshInternalChatMessages(selectedInternalChatId);button.disabled=false;
    }catch(error){console.error('Internal chat send failed:',error);say(error?.photo?error.message:'Message non envoyé. Vérifie que la discussion est encore ouverte et que la photo fait moins de 1 Mo après compression.',true);button.disabled=false;}
  });
  document.getElementById('driverStartInternalChat')?.addEventListener('click',()=>{if(selectedDriverId)startInternalChat(selectedDriverId);});
  (async()=>{await Promise.all([loadInternalContacts(),loadInternalChats()]);})();
  window.setInterval(()=>{if(document.visibilityState==='visible')void loadInternalChats();},30000);

  const createDriverForm = document.getElementById('createDriverForm');
  createDriverForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const values = new FormData(form);
    const payload = {
      username: String(values.get('username') || '').trim().toLowerCase(),
      full_name: String(values.get('full_name') || '').trim(),
      password: String(values.get('password') || '')
    };
    if (!/^[a-z0-9._-]{3,30}$/.test(payload.username)) {
      return say('Pseudo invalide : 3 à 30 caractères, lettres sans accent, chiffres, point, tiret ou underscore.', true);
    }
    if (payload.password.length < 10 || payload.password.length > 72) {
      return say('Le mot de passe doit contenir entre 10 et 72 caractères.', true);
    }
    submit.disabled = true;
    submit.textContent = 'Création…';
    try {
      const { data, error } = await db.functions.invoke('admin-create-driver', { body: payload });
      if (error) {
        console.error('Création livreur:', error);
        let message = 'Création impossible. Vérifie le déploiement de la fonction et la migration pseudo.';
        try {
          const details = await error.context?.json?.();
          if (details?.error === 'username_exists') message = 'Ce pseudo est déjà utilisé.';
          else if (details?.error === 'admin_required') message = 'Ton compte ne possède pas les droits administrateur.';
          else if (details?.error === 'invalid_password') message = 'Le mot de passe doit contenir au moins 10 caractères.';
        } catch {}
        return say(message, true);
      }
      if (!data?.id) return say('Réponse serveur incomplète : vérifie la liste des livreurs avant de recommencer.', true);
      form.reset();
      say(`Compte livreur « ${data.username} » créé.`);
      await loadDrivers();
    } catch (error) {
      console.error(error);
      say('Erreur réseau pendant la création du compte.', true);
    } finally {
      submit.disabled = false;
      submit.textContent = 'Créer le compte livreur';
    }
  });

  function updateOrderNotificationBadges(caliPendingCount = caliOrdersCache.filter(order=>(order.workflow_status||'pending')==='pending').length) {
    const actionableTourneo=ordersCache.filter(order=>order.source_system==='tourneo'&&order.status==='pending').length;
    const total=actionableTourneo+caliPendingCount;
    publishBellSnapshot();
    document.querySelectorAll('[data-orders-pending-badge]').forEach(badge=>{
      badge.textContent=String(total);badge.hidden=total===0;
      badge.setAttribute('aria-label',`${total} commande${total===1?'':'s'} à traiter`);
    });
  }

  const orderEventActionLabel = action => ({
    created:'Commande créée',created_and_assigned:'Commande créée et affectée',assigned:'Commande affectée à un livreur',
    reassigned:'Commande réaffectée',in_delivery:'Livraison commencée',delivered:'Commande livrée',
    not_delivered:'Livraison non effectuée',cancelled:'Commande annulée',removed_from_tour:'Commande retirée de la tournée',
    admin_status_override:'Statut corrigé par l’administration',pending:'Commande mise en attente',
    order_status_changed:'Statut de la commande modifié'
  })[String(action||'').toLowerCase()]||'Mise à jour de la commande';

  function renderMobileOrderCards() {
    const host=document.getElementById('ordersMobileCards');
    host.innerHTML=ordersCache.length?ordersCache.map(o=>{
      const source=o.source_system==='collaborator'?'COLLABORATEUR':o.source_system==='cali29'||caliOrdersCache.some(c=>c.linked_tourneo_order_id===o.id)?'CALI29':'Saisie manuelle';
      return `<button type="button" class="mobile-record-card" data-open-order-tracking="${escape(o.id)}" aria-haspopup="dialog"><span class="mobile-record-head"><strong>Commande #${escape(o.order_number)}</strong><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span></span><span class="mobile-record-meta">${source}${source==='Saisie manuelle'&&o.customer_name?' · '+escape(o.customer_name):''} · ${date(o.created_at)}</span><span class="mobile-record-address">${escape(o.address||'Adresse non renseignée')}</span><strong class="mobile-record-amount">${tourCashLabel(o)}</strong></button>`;
    }).join(''):'<p class="admin-note">Aucune commande enregistrée.</p>';
  }

  function editButton(o){
    return ['pending','assigned','in_delivery','not_delivered'].includes(o.status)&&!o.delivered_at&&!Number(o.collected_amount)
      ? '<button type="button" class="secondary-btn" data-edit-open="'+escape(o.id)+'">Modifier la commande</button>':'';
  }

function showCorrectionAlert(form,message){
 if(!form.isConnected)return;
 const box=document.createElement('dialog');
 box.setAttribute('role','alertdialog');
 box.setAttribute('aria-labelledby','correction-title');
 box.setAttribute('aria-describedby','correction-message');
 box.style.cssText='position:fixed;inset:0;margin:auto;box-sizing:border-box;width:min(390px,92vw);height:fit-content;max-height:85dvh;overflow:auto;background:#111b30;color:white;padding:20px;border:2px solid #ff808b;border-radius:20px;box-shadow:0 0 0 100vmax #020611bf;text-align:left;overflow-wrap:anywhere';
 box.innerHTML='<h2 id="correction-title" style="color:#ffabb2;font:700 21px/1.3 system-ui;margin:0 0 12px"></h2><p id="correction-message" style="font:16px/1.5 system-ui;color:white;margin:0 0 20px"></p><button autofocus type="button" style="background:#6437d7;color:white;width:100%;min-height:48px;border:0;border-radius:12px;font:600 16px system-ui">Revenir à la commande</button>';
 const assigning=form.id==='assignForm';
 const driver=/stock (disponible )?du livreur insuffisant/i.test(message);
 box.querySelector('h2').textContent=driver?'Stock du livreur insuffisant':assigning?'Affectation impossible':'Correction refusée';
 box.querySelector('p').textContent=driver&&assigning?'La commande n’a pas été affectée. Choisis un autre livreur ou complète son stock disponible avant de réessayer.':driver?'La modification n’a pas été enregistrée. Réduisez la quantité ou réapprovisionnez le livreur avant de réessayer.':message;
 box.querySelector('button').onclick=()=>box.close();
 box.onclose=()=>{box.remove();if(driver&&assigning)form.elements.driver_id.focus();else if(driver)form.querySelector('[data-qty], [data-lines] input[type=number]')?.focus()};
 document.body.append(box);box.showModal();
}
  document.addEventListener('click',async event=>{
    const button=event.target.closest('[data-edit-open],[data-edit-inbox]');
    if(!button||button.disabled)return;
    const id=button.dataset.editOpen||button.dataset.editInbox;
    const inbox=button.hasAttribute('data-edit-inbox');
    button.disabled=true;
    try{
      const result=inbox
        ? await db.from('cali29_confirmed_orders').select('id,external_reference,edit_version,items,total,workflow_status,operational_order_id,linked_tourneo_order_id').eq('id',id).single()
        : await db.from('orders').select('id,order_number,status,source_system,expected_total,updated_at,delivered_at,collected_amount,order_items(product_id,product_name,quantity,unit_price)').eq('id',id).single();
      const o=result.data;
      if(!o||(inbox?o.workflow_status!=='validated'||o.operational_order_id||o.linked_tourneo_order_id:!editButton(o)))throw Error('Commande indisponible. Actualise la liste.');
      let rows=o.order_items;
      if(inbox){
        const {data,error}=await db.from('cali29_product_mappings').select('product_id,source_name_key').eq('source_unit_key','*');
        if(error)throw error;
        rows=o.items.map(i=>{
          const quantity=caliStockQuantity(i);
          return {product_id:data.find(m=>m.source_name_key===i.name.trim().toLowerCase().replace(/\s+/g,' '))?.product_id,
            product_name:i.name,quantity,unit_price:Math.round(i.unit_price*i.quantity*10000/quantity)/100};
        });
      }
      showOrderEditor(o,rows,inbox);
    }catch(err){window.alert(err.message||'Lecture impossible. Réessaie.')}
    finally{button.disabled=false}
  });

  function showOrderEditor(o,rows,inbox){
    const dialog=document.createElement('dialog');
    dialog.className='driver-action-dialog cali-order-dialog open-order-editor';
    dialog.setAttribute('aria-labelledby','edit-title');
    const original=inbox?Math.round(o.total*100):Number(o.expected_total);
    dialog.innerHTML=`<section class="cali-order-detail">
      <button type="button" class="driver-dialog-close" aria-label="Fermer">×</button>
      <h2 id="edit-title">Modifier ${escape(inbox?o.external_reference:'#'+o.order_number)}</h2>
      <form class="admin-form received-editor">
        <p>Montant actuel · ${euros(original)}. ${o.source_system==='collaborator'?'La correction actualise le compte collaborateur et le stock central.':inbox||o.source_system==='cali29'?'Correction dans TOURNEO uniquement. Informe le client du changement.':''}</p>
        <div data-lines></div><button type="button" class="secondary-btn" data-add>Ajouter un article</button>
        <output aria-live="polite"></output>
        <label>Montant convenu (€)<input name="total" type="number" step=".01" min="0" max="99999999.99" inputmode="decimal" required></label>
        <small>Le montant suit les articles jusqu’à ce que tu le modifies manuellement.</small>
        <label>Motif de la modification<input name="reason" maxlength="200" required></label>
        <p role="alert"></p><button type="submit" class="primary-btn">Enregistrer la correction</button>
      </form></section>`;
    document.body.append(dialog);
    dialog.onclose=()=>dialog.remove();
    dialog.querySelector('.driver-dialog-close').onclick=()=>dialog.close();
    const form=dialog.querySelector('form'),list=form.querySelector('[data-lines]'),total=form.elements.total;
    const error=form.querySelector('[role=alert]'),save=form.querySelector('[type=submit]');
    let changed=false,manual=false;
    total.value=(original/100).toFixed(2);
    total.oninput=()=>{manual=total.value!==''};
    const read=()=>[...list.children].map(row=>({
      product_id:row.querySelector('select').value,quantity:Number(row.querySelector('[data-qty]').value),
      unit_price:Math.round(Number(row.querySelector('[data-price]').value)*10000)/100
    }));
    function calculate(edit){
      changed=changed||edit;
      const sum=read().reduce((acc,x)=>acc+Math.round(x.quantity*x.unit_price),0);
      form.querySelector('output').textContent='Total des articles · '+euros(sum);
      if(edit&&!manual)total.value=(sum/100).toFixed(2);
    }
    function add(item){
      const row=document.createElement('section');
      row.className='cali-detail-section';
      row.innerHTML=`<label>Produit<select><option value="">${escape(item?.product_name||'Choisir un produit')}</option>${productCatalog.filter(p=>p.active).map(p=>'<option value="'+escape(p.id)+'">'+escape(p.name)+' · '+escape(p.unit)+'</option>').join('')}</select></label>
        <label>Quantité<input data-qty type="number" required min=".001" step=".001" inputmode="decimal"></label>
        <label>Prix unitaire (€)<input data-price type="number" required min="0" step=".0001" inputmode="decimal"></label>
        <button type="button" class="text-btn">Retirer cet article</button>`;
      const select=row.querySelector('select'),price=row.querySelector('[data-price]');
      select.value=item?.product_id||'';
      if(select.selectedIndex<0)select.selectedIndex=0;
      row.querySelector('[data-qty]').value=item?.quantity??1;
      price.value=item?Number((item.unit_price/100).toFixed(4)):0;
      select.onchange=()=>{price.value=(productCatalog.find(p=>p.id===select.value)?.default_price||0)/100;calculate(true)};
      row.querySelector('button').onclick=()=>{row.remove();calculate(true)};
      list.append(row);
    }
    rows.forEach(add);calculate(false);
    list.oninput=()=>calculate(true);
    form.querySelector('[data-add]').onclick=()=>{add();calculate(true);list.lastChild.querySelector('select').focus()};
    form.onsubmit=async ev=>{
      ev.preventDefault();if(save.disabled)return;
      const items=read();
      if(changed&&(!items.length||items.some(x=>!x.product_id)||new Set(items.map(x=>x.product_id)).size!==items.length)){
        error.textContent='Choisis au moins un article et regroupe les quantités d’un même produit.';return;
      }
      save.disabled=true;error.textContent='Enregistrement…';
      try{
        const {error:failure}=await db.rpc('admin_edit_open_order',{p_id:o.id,p_updated:o.updated_at||null,p_version:inbox?o.edit_version:null,
          p_total:Math.round(Number(total.value)*100),p_items:changed?items:null,p_reason:form.elements.reason.value.trim()});
        if(failure)throw failure;
      }catch(err){error.textContent=err.message||'Enregistrement impossible.';save.disabled=false;showCorrectionAlert(form,error.textContent);return}
      dialog.close();
      for(const d of [orderTrackingDialog,caliOrderDialog,document.getElementById('tourTrackingDialog')])if(d?.open)d.close();
      if(refreshInFlight)await refreshInFlight;
      await refresh();say('Commande corrigée.');
    };
    dialog.showModal();
  }

  function renderOrderRows() {
    const body = document.getElementById('ordersTable');
    renderMobileOrderCards();
    body.innerHTML=ordersCache.length ? ordersCache.map(o=>{
      const recap=(o.order_items||[]).map(i=>{const unit=displayOrderUnit(i.unit);return `${escape(i.quantity)} × ${escape(displayOrderName(i.product_name))}${unit?` (${escape(unit)})`:''}`;}).join('<br>');
      const reason=o.cancellation_reason||o.non_delivery_reason;
      const history=(o.order_events||[]).map(e=>{
        const transition=e.old_status&&e.new_status?`${statusLabel(e.old_status)} → ${statusLabel(e.new_status)}`:e.new_status?`Statut : ${statusLabel(e.new_status)}`:'';
        const note=e.details?.reason||e.details?.note||e.details?.comment||'';
        return `<p class="order-history-event"><strong>${escape(orderEventActionLabel(e.action))}</strong>${transition?`<small class="order-history-transition">${escape(transition)}</small>`:''}<small>${date(e.created_at)} · ${escape(e.actor_name||'Système')}</small>${note?`<small>Motif : ${escape(note)}</small>`:''}</p>`;
      }).join('');
      const chat=caliChats.find(c=>c.tourneo_order_id===o.id);
      const terminal=['delivered','cancelled'].includes(o.status);
      const linkedCaliOrder=caliOrdersCache.some(c=>c.linked_tourneo_order_id===o.id);
      const isCaliOrder=o.source_system==='cali29'||linkedCaliOrder;
      const chatAction=isCaliOrder&&chat?`<button class="text-btn" type="button" data-chat-order="${escape(o.id)}">${chat.status==='open'?'Voir discussion':'Historique chat'}</button>` : '';
      const sourceLabel=o.source_system==='collaborator'?'Collaborateur':isCaliOrder?'Commande CALI29':'Saisie manuelle';
      return `<tr data-recap-row data-manual="${o.source_system==='tourneo'&&!isCaliOrder}" data-filter-status="${o.status==='pending'?'validated':escape(o.status)}" data-request-key="${escape(o.collaborator_request_id||'')}" data-hold-order="${escape(o.id)}"><td>${recapLink(o.id,"#"+o.order_number)}<small class="order-source-badge ${isCaliOrder?'is-cali29':'is-tourneo'}">${sourceLabel}</small>${isCaliOrder&&o.external_reference?`<small>Réf. ${escape(o.external_reference)}</small>`:''}</td><td>${sourceLabel==='Saisie manuelle'&&o.customer_name?'<strong>'+escape(o.customer_name)+'</strong><br>':''}${escape(o.address)}${recap?`<br><small>${recap}</small>`:''}${reason?`<br><small class="order-reason">Motif : ${escape(reason)}</small>`:''}${history?`<details class="order-history"><summary>Historique (${o.order_events.length})</summary>${history}</details>`:''}</td><td>${tourCashLabel(o)}</td><td><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span></td><td>${date(o.created_at)}</td><td class="order-row-actions">${editButton(o)}${chatAction}${!['delivered','cancelled'].includes(o.status)?`<button class="text-btn" type="button" data-hold-action="${escape(o.id)}">Attente</button>`:''}${['pending','assigned','in_delivery'].includes(o.status)?`<button class="text-btn admin-cancel" type="button" data-id="${escape(o.id)}">Annuler</button>`:''}<button class="text-btn admin-delete-order" type="button" data-delete-order="${escape(o.id)}" data-confirm-reference="${escape(o.order_number)}" aria-label="Supprimer définitivement la commande ${escape(o.order_number)}" title="Supprimer définitivement">×</button></td></tr>`;
    }).join('') : '<tr><td colspan="6">Aucune commande. Tu peux créer la première ci-dessus.</td></tr>';
  }

  let pendingCollaborators=[];
  async function loadPendingCollaborators(){
    const rows=[];
    for(let start=0;;start+=250){
      const {data,error}=await db.from('orders')
        .select('id,order_number,address,source_system,expected_total,collaborator_request_id')
        .eq('source_system','collaborator').eq('status','pending')
        .order('updated_at',{ascending:false}).order('id').range(start,start+249);
      if(error){
        say('Liste des commandes collaborateurs incomplète. Actualise les commandes.',true);
        return null;
      }
      rows.push(...data.filter(o=>o.collaborator_request_id));
      if(data.length<250)return rows;
    }
  }
  function tourCashAmount(order){
    if(order.source_system!=='collaborator')return Number(order.expected_total||0);
    return order.status==='delivered'?Number(order.collected_amount||0):0;
  }
  function tourCashLabel(order){
    if(order.source_system!=='collaborator')return euros(order.expected_total);
    if(order.status==='delivered'&&!Number(order.collected_amount))return 'Livrée sans encaissement'; return order.status==='delivered'?'Déclaré et validé · '+euros(tourCashAmount(order)):'Hors caisse avant validation';
  }
  async function loadOrders() {
    const body = document.getElementById('ordersTable');
    const { data, error } = await db.from('orders').select('id,order_number,customer_name,address,status,expected_total,collected_amount,created_at,delivered_at,updated_at,cancellation_reason,non_delivery_reason,source_system,external_reference,collaborator_request_id,tour_id,assigned_driver_id,order_items(product_name,unit,quantity,unit_price)').in('source_system',['tourneo','cali29','collaborator']).order('created_at',{ascending:false}).limit(250);
    if (error) { body.innerHTML='<tr><td colspan="6">Chargement impossible. Vérifie les droits Data API.</td></tr>'; throw error; }
    const orders = data || [];
    if(orders.length){
      const [{data:events},{data:actors}]=await Promise.all([
        db.from('order_events').select('order_id,actor_id,action,old_status,new_status,details,created_at').in('order_id',orders.map(o=>o.id)).order('created_at',{ascending:false}).limit(1500),
        db.from('profiles').select('id,full_name,role').limit(500)
      ]);
      const actorMap=new Map((actors||[]).map(p=>[p.id,p.full_name||p.role||'Utilisateur']));
      const eventMap=new Map();
      (events||[]).forEach(e=>{e.actor_name=actorMap.get(e.actor_id)||(e.actor_id?'Utilisateur':'Système');const rows=eventMap.get(e.order_id)||[];rows.push(e);eventMap.set(e.order_id,rows);});
      orders.forEach(o=>o.order_events=eventMap.get(o.id)||[]);
    }
    pendingCollaborators=await loadPendingCollaborators() ??
      orders.filter(o=>o.source_system==='collaborator'&&o.status==='pending'&&o.collaborator_request_id);
    ordersCache=orders;
    renderDashboardLists();
    const today = dashboardDetailDateKey(new Date());
    document.getElementById('statToday').textContent=orders.filter(o=>dashboardDetailDateKey(o.created_at)===today).length;
    document.getElementById('statPending').textContent=orders.filter(o=>o.status==='pending').length;
    document.getElementById('statDelivery').textContent=orders.filter(o=>o.status==='in_delivery').length;
    renderOrderRows();
    updateOrderNotificationBadges();
    refreshAssignmentOrderOptions();
  }

  function refreshAssignmentOrderOptions(){
    if(assignmentDraftActive||assignmentForm?.contains(document.activeElement))return;
    const select=document.getElementById('assignOrder');if(!select)return;
    const previous=select.value;
    const tourneoOptions=ordersCache.filter(o=>o.source_system==='tourneo'&&['pending','assigned','not_delivered'].includes(o.status))
      .map(o=>({value:o.id,label:`TOURNEO · #${o.order_number} · ${statusLabel(o.status)} · ${o.address}`}));
    const caliOptions=caliOrdersCache.filter(o=>['validated','assigned','not_delivered'].includes(o.workflow_status||'pending'))
      .map(o=>({value:`cali29:${o.id}`,label:`CALI29 · ${o.external_reference} · ${o.workflow_status==='validated'?'Validée · à affecter':o.workflow_status==='not_delivered'?'Non livrée · à réaffecter':'Affectée · à déplacer'} · ${caliAddress(o.delivery)||'Adresse non renseignée'} · ${euros(Number(o.total)*100)}`}));
    const collaboratorOptions=pendingCollaborators
      .map(o=>({value:'collaborator:'+o.collaborator_request_id,label:`COLLABORATEUR · #${o.order_number} · À affecter · ${o.address} · ${tourCashLabel(o)}`}));
    const options=[...collaboratorOptions,...tourneoOptions,...caliOptions];
    select.innerHTML=`<option value="" disabled selected>${options.length?'Choisir une commande':'Aucune commande à affecter'}</option>${options.map(o=>`<option value="${escape(o.value)}">${escape(o.label)}</option>`).join('')}`;
    if(options.some(o=>o.value===previous))select.value=previous;
  }

  const caliAddress = delivery => [delivery?.adresse, delivery?.codePostal, delivery?.ville].filter(Boolean).join(' ');
  const caliRecap = order => {
    const items = (order.items || []).map(item => {const quantity=caliStockQuantity(item);return `• ${quantity} G × ${displayOrderName(item.name)} — ${euros(caliUnitPrice(item) * 100)} / G = ${euros(Number(item.quantity || 0) * Number(item.unit_price || 0) * 100)}`;}).join('\n');
    const totals = order.totals || {};
    return [
      `CALI29 — COMMANDE ${order.external_reference}`,
      '',
      'DÉTAIL DE LA COMMANDE',
      items || 'Détail indisponible',
      '',
      `ADRESSE : ${caliAddress(order.delivery) || 'Adresse non renseignée'}`,
      order.delivery?.heureSouhaitee ? `HEURE SOUHAITÉE : ${order.delivery.heureSouhaitee}` : '',
      order.delivery?.instructions ? `Instructions : ${order.delivery.instructions}` : '',
      totals.subtotal != null ? `Sous-total : ${euros(Number(totals.subtotal) * 100)}` : '',
      totals.discount ? `Remise : ${euros(Number(totals.discount) * 100)}` : '',
      totals.delivery_fee ? `Livraison : ${euros(Number(totals.delivery_fee) * 100)}` : '',
      `MONTANT TOTAL : ${euros(Number(order.total) * 100)}`
    ].filter(line => line !== '').join('\n');
  };

  async function loadCaliOrders() {
    const body = document.getElementById('caliOrdersTable');
    const { data, error } = await db.from('cali29_confirmed_orders')
      .select('id,edit_version,edit_ticket,external_reference,customer_id,delivery,items,totals,total,status,workflow_status,refusal_reason,received_at,operational_order_id,linked_tourneo_order_id')
      .is('archived_at',null).order('received_at', { ascending: false }).limit(300);
    if (error) {
      body.innerHTML = '<tr><td colspan="6">File CALI29 indisponible. Vérifie la migration 202612110004.</td></tr>';
      throw error;
    }
    caliOrdersCache = data || [];
    renderDashboardLists();
    refreshAssignmentOrderOptions();
    const pendingCount=caliOrdersCache.filter(order=>(order.workflow_status||'pending')==='pending').length;
    const queueBadge=document.getElementById('caliPendingCount');
    queueBadge.textContent=String(pendingCount);queueBadge.hidden=pendingCount===0;
    queueBadge.setAttribute('aria-label',`${pendingCount} commande${pendingCount===1?'':'s'} en attente de validation`);
    updateOrderNotificationBadges(pendingCount);
    const newPending=(data||[]).filter(order=>(order.workflow_status||'pending')==='pending').map(order=>order.external_reference);
    if(knownCaliOrderReferences){const incoming=newPending.filter(reference=>!knownCaliOrderReferences.has(reference));if(incoming.length)say(`Nouvelle commande CALI29 reçue${incoming.length>1?'s':''} : ${incoming.join(', ')}.`);}
    knownCaliOrderReferences=new Set((data||[]).map(order=>order.external_reference));
    renderOrderRows();
    const workflowLabel = {pending:'En attente de validation',validated:'Validée · à affecter',refused:'Refusée',assigned:'Affectée à une tournée',in_delivery:'En livraison',delivered:'Livrée',not_delivered:'Non livrée',cancelled:'Annulée'};
    body.innerHTML = data?.length ? data.map(order => {
      const status = order.workflow_status || 'pending';
      const operationOrder = ordersCache.find(candidate => candidate.id === (order.operational_order_id || order.linked_tourneo_order_id));
      const assignedTour = toursCache.find(tour => tour.id === operationOrder?.tour_id);
      const statusText=workflowLabel[status]||'État à vérifier';
      const assignment = status === 'validated' || status === 'not_delivered'
        ? '<small>Affectation disponible dans Commandes → Affecter une commande.</small>'
        : operationOrder ? `<small>Commande TOURNEO #${escape(operationOrder.order_number)}<br>${escape(assignedTour?.profiles?.full_name||'Livreur')} · ${escape(assignedTour?.status==='in_progress'?'Tournée en cours':assignedTour?.status==='closed'?'Tournée clôturée':'Tournée prévue')}</small>`
          : order.refusal_reason ? `<small>${escape(order.refusal_reason)}</small>` : '<span>—</span>';
      const canArchive=['pending','validated','refused','cancelled'].includes(status)
        &&(!operationOrder||(status==='cancelled'&&operationOrder.status==='cancelled'));
      const amount=euros(Number(order.total)*100);
      const address=caliAddress(order.delivery)||'Adresse non renseignée';
      return `<tr data-hold-ref="${escape(order.external_reference)}" class="cali-inbox-row status-${escape(status)}" data-filter-status="${escape(status)}" data-operation="${escape(order.operational_order_id||'')}" data-linked="${escape(order.linked_tourneo_order_id||'')}" data-cali-order-row="${escape(order.id)}"><td><div class="cali-order-row-actions"><button class="cali-order-open" type="button" data-open-cali-order="${escape(order.id)}"><span class="cali-order-open-head"><strong>${escape(order.external_reference)}</strong><span class="order-status status-${escape(status)}">${escape(statusText)}</span></span><small>Reçue le ${date(order.received_at)}</small><span class="cali-order-open-mobile"><strong>${amount}</strong><small>${escape(address)}</small></span><small class="cali-order-open-hint">Ouvrir la fiche</small></button><button class="text-btn admin-delete-order" type="button" data-delete-cali-order="${escape(order.id)}" data-confirm-reference="${escape(order.external_reference)}" aria-label="Supprimer définitivement la commande CALI29 ${escape(order.external_reference)}" title="Supprimer définitivement">×</button></div></td><td><small>${escape(address)}</small>${order.delivery?.heureSouhaitee ? `<small style="display:block">Souhait : ${escape(order.delivery.heureSouhaitee)}</small>` : ''}${order.delivery?.instructions ? `<small style="display:block">${escape(order.delivery.instructions)}</small>` : ''}</td><td><small>${(order.items||[]).map(item=>`${escape(caliStockQuantity(item))} G × ${escape(displayOrderName(item.name))}`).join('<br>')||'—'}</small></td><td><strong>${amount}</strong></td><td><span class="order-status status-${escape(status)}">${escape(statusText)}</span></td><td>${assignment}${canArchive?'<small>Ouvre la fiche pour traiter ou archiver.</small>':''}</td></tr>`;
    }).join('') : '<tr><td colspan="6">Aucune commande pour ce filtre.</td></tr>';
    const mobileHost=document.getElementById('caliMobileCards');
    mobileHost.innerHTML=body.querySelectorAll('[data-cali-order-row]').length?[...body.querySelectorAll('[data-cali-order-row]')].map(row=>{
      const button=row.querySelector('[data-open-cali-order]');
      return `<button type="button" class="mobile-record-card" data-hold-ref="${escape(caliOrdersCache.find(c=>c.id===row.dataset.caliOrderRow)?.external_reference||'')}" data-open-cali-order="${escape(row.dataset.caliOrderRow)}" aria-haspopup="dialog">${button.querySelector('.cali-order-open-head').outerHTML}${button.querySelector('small').outerHTML}${button.querySelector('.cali-order-open-mobile').outerHTML}</button>`;
    }).join(''):'<p class="admin-note">Aucune commande pour ce filtre.</p>';
  }

  const caliOrderDialog=document.getElementById('caliOrderDialog');
  function openCaliRemoval(order){
    openAdminWorkflow({type:'hard_delete_order',caliId:order.id,title:'Supprimer définitivement la commande',
      confirmReference:order.external_reference,description:'Référence à recopier · '+order.external_reference+' · '+euros(Math.round(Number(order.total)*100))+' · '+date(order.received_at)+'. Suppression irréversible de la file V3 et de toute commande liée. Les mouvements de caisse et de stock restent conservés.',
      noteRequired:true,confirmLabel:'Supprimer définitivement'});
  }
  const archive=document.getElementById('cancelArchive');
  async function loadCancelled(){
    if(!archive.open)return;
    const list=document.getElementById('cancelList');
    list.textContent='Chargement…';
    const {data,error}=await db.from('cali29_confirmed_orders').select('id,external_reference,total,received_at')
      .eq('workflow_status','cancelled').not('archived_at','is',null).order('received_at',{ascending:false});
    list.textContent=error?'Archives indisponibles.':data.length?'':'Aucune annulation archivée.';
    for(const order of data||[]){
      const row=document.createElement('article');
      row.textContent=order.external_reference+' · '+date(order.received_at)+' · '+euros(Math.round(Number(order.total)*100));
      const button=document.createElement('button');
      button.type='button';button.className='secondary-btn';button.textContent='Supprimer définitivement';
      button.onclick=()=>openCaliRemoval(order);
      row.append(button);list.append(row);
    }
  }
  archive.addEventListener('toggle',loadCancelled);
  async function editReceived(o){
    const body=document.getElementById('caliOrderDialogBody'),actions=document.getElementById('caliOrderDialogActions');
    actions.replaceChildren();
    body.innerHTML='<h2 id="caliOrderDialogTitle">Modifier '+escape(o.external_reference)+'</h2><p role="status">Chargement…</p>';
    const msg=body.querySelector('[role=status]');
    const call=(action,patch)=>db.functions.invoke('admin-revise',{body:{action,id:o.id,version:o.edit_version,patch}});
    caliOrderDialog.showModal();
    caliOrderDialog.scrollTop=0;
    async function send(action,patch){
      msg.textContent='Synchronisation…';
      const {data,error}=await call(action,patch);
      const ok=!error&&data?.status==='ok';
      if(ok||error||data?.status==='pending'||['edit_in_progress','order_changed'].includes(data?.code)){
        if(msg.isConnected)caliOrderDialog.close();
        await loadCaliOrders();
        if(ok){say('Commande corrigée. Vérifie le récapitulatif avant validation.');if(!caliOrderDialog.open)openCaliOrderDetail(o.id);}
        else say('Vérifie la fiche actualisée. Si la synchronisation est en attente, appuie sur Reprendre.',true);
        return;
      }
      msg.textContent=({unavailable:'Produit indisponible. Remplace-le ou retire-le.',unknown_product:'Produit non associé au stock Tourneo.',reward_locked:'Avantage réservé. Conserve la remise et le minimum requis.',reserved:'Stock déjà réservé. Modification bloquée.',invalid_fields:'Vérifie les coordonnées et les montants.'})[data?.code]||'Correction refusée. Vérifie les articles et le statut.';
      msg.setAttribute('role','alert');msg.scrollIntoView({block:'nearest'});
    }
    if(o.edit_ticket)return send('retry');
    const {data:catalog,error}=await call('catalog');
    if(!msg.isConnected||!caliOrderDialog.open)return;
    if(error||!Array.isArray(catalog)){msg.textContent='Catalogue indisponible. Ferme et réessaie.';return}
    const d=o.delivery||{},form=document.createElement('form');
    form.className='admin-form received-editor';
    const field=(title,key,value,attrs='required maxlength="250"')=>`<label>${title}<input name="${key}" value="${escape(value??'')}" ${attrs}></label>`;
    const money='required type="number" step=".01" min="0" inputmode="decimal"';
    form.innerHTML=field('Adresse','address',d.adresse)+field('Code postal','postal',d.codePostal,'required pattern="[0-9]{5}" inputmode="numeric"')+
      field('Ville','city',d.ville)+field('Heure souhaitée','time',String(d.heureSouhaitee||'').slice(0,5),'type="time"')+
      field('Instructions','instructions',d.instructions,'maxlength="500"')+
      '<div data-lines></div><button type="button" class="secondary-btn" data-add>Ajouter un article</button><small>Vérifie les prix convenus, les promotions et les frais après modification. Les montants ne sont pas recalculés selon la ville.</small>'+
      field('Frais de livraison (€)','fee',o.totals?.delivery_fee||0,money)+field('Remise (€)','discount',o.totals?.discount||0,money)+field('Motif interne','reason','','required maxlength="200"')+
      '<output aria-live="polite"></output><button type="submit" class="primary-btn">Enregistrer la correction</button>';
    body.append(form);msg.textContent='La commande restera à valider.';
    const list=form.querySelector('[data-lines]'),submit=form.querySelector('[type=submit]');
    const cents=x=>Math.round(Number(x)*100);
    function collect(){
      const patch=Object.fromEntries(new FormData(form));
      patch.fee=cents(patch.fee);patch.discount=cents(patch.discount);
      patch.items=[...list.children].map(row=>{
        const product=catalog.find(p=>p.id===row.querySelector('select').value);
        const [size,qty,price]=[...row.querySelectorAll('input')].map(i=>Number(i.value));
        return {id:product?.id,name:product?.name,size,qty,price:cents(price)};
      });
      const sum=patch.items.reduce((s,x)=>s+x.price*x.qty,0);
      patch.expected=sum+patch.fee-patch.discount;
      form.querySelector('output').textContent='Avant '+euros(cents(o.total))+' · Nouveau total '+euros(patch.expected);
      submit.disabled=!patch.items.length||patch.discount>sum||patch.items.some(x=>!x.id);
      return patch;
    }
    function add(item){
      const row=document.createElement('section');row.className='cali-detail-section';
      const current=catalog.find(p=>p.name===item?.name&&!p.sold_out);
      row.innerHTML='<label>Article<select required><option value="">'+escape(item&&!current?item.name+' · à remplacer':'Choisir un produit')+'</option>'+catalog.filter(p=>!p.sold_out).map(p=>'<option value="'+escape(p.id)+'">'+escape(p.name)+'</option>').join('')+'</select></label>'+
        field('Volume par lot (g)','size',item?caliStockQuantity(item)/Number(item.quantity):'','type="number" step=".001" min=".001" required')+
        field('Nombre de lots','qty',item?.quantity||1,'type="number" min="1" max="999" required')+
        field('Prix convenu par lot (€)','price',item?.unit_price,money.replace('min="0"','min=".01"'))+
        '<button class="text-btn" type="button">Retirer cet article</button>';
      list.append(row);
      const select=row.querySelector('select'),[size,,price]=row.querySelectorAll('input');
      select.value=current?.id||'';
      const rates=()=>catalog.find(p=>p.id===select.value)?.product_prices?.filter(t=>t.city==null)||[];
      select.onchange=()=>{const rate=rates()[0];size.value=rate?.quantity_min||'';price.value=rate?.total_price||'';collect()};
      size.onchange=()=>{const rate=rates().find(t=>Number(t.quantity_min)===Number(size.value));price.value=rate?.total_price||'';collect()};
      row.querySelector('button').onclick=()=>{row.remove();collect()};
      collect();
    }
    o.items.forEach(add);form.oninput=collect;form.querySelector('[data-add]').onclick=()=>add();
    form.onsubmit=async ev=>{
      ev.preventDefault();const patch=collect();
      if(submit.disabled||!confirm('Enregistrer '+o.external_reference+' pour '+euros(patch.expected)+' après accord du client ?'))return;
      form.inert=true;submit.disabled=true;
      try{await send('save',patch)}finally{form.inert=false;collect()}
    };
  }
  function openCaliOrderDetail(orderId){
    const order=caliOrdersCache.find(row=>row.id===orderId);if(!order)return;
    const workflowLabel={pending:'En attente de validation',validated:'Validée · à affecter',refused:'Refusée',assigned:'Affectée à une tournée',in_delivery:'En livraison',delivered:'Livrée',not_delivered:'Non livrée',cancelled:'Annulée'};
    const status=order.workflow_status||'pending';
    const operationalOrder=ordersCache.find(candidate=>candidate.id===(order.operational_order_id||order.linked_tourneo_order_id));
    const assignedTour=toursCache.find(tour=>tour.id===operationalOrder?.tour_id);
    const lines=(order.items||[]).map(item=>{
      const quantity=caliStockQuantity(item),price=caliUnitPrice(item)*100,total=Number(item.quantity||0)*Number(item.unit_price||0)*100;
      return `<li><div><strong>${escape(quantity)} G × ${escape(displayOrderName(item.name))}</strong><small>${euros(price)} / G</small></div><b>${euros(total)}</b></li>`;
    }).join('');
    const address=caliAddress(order.delivery)||'Adresse non renseignée';
    const linkedInfo=operationalOrder?`<section class="cali-detail-section"><h3>Suivi TOURNEO</h3><div class="cali-detail-status">${recapLink(operationalOrder.id,"Commande #"+operationalOrder.order_number)}<span class="order-status status-${escape(operationalOrder.status)}">${escape(statusLabel(operationalOrder.status))}</span></div><p>${escape(assignedTour?.profiles?.full_name||'Livreur non renseigné')} · ${escape(assignedTour?.status==='in_progress'?'Tournée en cours':assignedTour?.status==='closed'?'Tournée clôturée':assignedTour?.status==='cancelled'?'Tournée annulée':'Tournée prévue')}</p></section>`:'';
    document.getElementById('caliOrderDialogBody').innerHTML=`<div class="cali-detail-title"><h2 id="caliOrderDialogTitle">Commande ${escape(order.external_reference)}</h2><span class="order-status status-${escape(status)}">${escape(workflowLabel[status]||'État à vérifier')}</span></div><p class="cali-detail-date">Reçue le ${date(order.received_at)}</p><section class="cali-detail-section"><h3>Livraison</h3><p><strong>${escape(address)}</strong></p>${order.delivery?.heureSouhaitee?`<p>Heure souhaitée : ${escape(order.delivery.heureSouhaitee)}</p>`:''}${order.delivery?.instructions?`<p>Consigne : ${escape(order.delivery.instructions)}</p>`:''}</section><section class="cali-detail-section"><h3>Articles</h3><ul class="cali-detail-items">${lines||'<li>Détail des articles indisponible.</li>'}</ul></section><div class="cali-detail-total"><span>Total de la commande</span><strong>${euros(Number(order.total)*100)}</strong></div>${linkedInfo}${order.refusal_reason?`<section class="cali-detail-section"><h3>Motif enregistré</h3><p>${escape(order.refusal_reason)}</p></section>`:''}`;
    const actions=[];
    if(!['delivered','cancelled','refused'].includes(status))actions.push('<button class="secondary-btn" type="button" data-cali-detail-action="hold">Gérer la mise en attente</button>');
    if(status==='pending'){
      actions.push('<button class="secondary-btn" type="button" data-cali-detail-action="contact">Contacter</button>');
      actions.push('<button class="primary-btn" type="button" data-cali-detail-action="validate">Valider la commande</button>');
      actions.push('<button class="secondary-btn cali-detail-danger" type="button" data-cali-detail-action="refuse">Refuser</button>');
    }
    if(['validated','not_delivered'].includes(status))actions.push('<button class="primary-btn" type="button" data-cali-detail-action="assign">Affecter à une tournée</button>');
    if(operationalOrder?.tour_id&&operationalOrder.assigned_driver_id&&operationalOrder.status!=='cancelled')actions.push('<button class="secondary-btn" type="button" data-cali-detail-action="status">Modifier le statut</button>');
    const canArchive=['pending','validated','refused','cancelled'].includes(status)
      &&(!operationalOrder||(status==='cancelled'&&operationalOrder.status==='cancelled'));
    const detached=status==='validated'&&operationalOrder?.status==='pending'&&!operationalOrder.tour_id&&!operationalOrder.assigned_driver_id;
    if(detached)actions.push('<p class="admin-note">Commande sans tournée. Vous pouvez la réaffecter ou la supprimer.</p>');
    if(status==='cancelled'||detached)actions.push('<button class="secondary-btn cali-detail-danger" type="button" data-cali-detail-action="delete">Supprimer définitivement</button>');
    if(canArchive)actions.push('<button class="secondary-btn cali-detail-danger" type="button" data-cali-detail-action="archive">Supprimer de la file</button>');
    actions.push('<button class="secondary-btn" type="button" data-close-cali-order>Fermer la fiche</button>');
    if(operationalOrder)actions.unshift(editButton(operationalOrder));
    else if(status==='validated'&&!order.operational_order_id&&!order.linked_tourneo_order_id)actions.unshift('<button class="secondary-btn" type="button" data-edit-inbox="'+escape(order.id)+'">Modifier la commande</button>');
    if(status==='pending'&&!operationalOrder){
      if(order.edit_ticket)actions.splice(0,actions.length-1);
      actions.unshift('<button class="secondary-btn" type="button" data-cali-detail-action="edit">'+(order.edit_ticket?'Reprendre la synchronisation':'Modifier la commande')+'</button>');
    }
    document.getElementById('caliOrderDialogActions').innerHTML=actions.join('');
    caliOrderDialog.dataset.orderId=order.id;
    caliOrderDialog.showModal();
  }
  caliOrderDialog.querySelectorAll('[data-close-cali-order]').forEach(button=>button.addEventListener('click',()=>caliOrderDialog.close()));
  caliOrderDialog.addEventListener('click',async event=>{
    if(event.target===caliOrderDialog){caliOrderDialog.close();return;}
    if(event.target.closest('[data-close-cali-order]')){caliOrderDialog.close();return;}
    const button=event.target.closest('[data-cali-detail-action]');if(!button)return;
    const openedId=caliOrderDialog.dataset.orderId;
    const selected=caliOrdersCache.find(row=>row.id===openedId);
    if(!selected)return;
    const operationalOrder=ordersCache.find(candidate=>candidate.id===(selected.operational_order_id||selected.linked_tourneo_order_id));
    const action=button.dataset.caliDetailAction;caliOrderDialog.close();
    if(action==='edit')return editReceived(selected);
    if(action==='contact'){
      button.disabled=true;
      try {
        await caliChatRequest({action:'open',tourneo_order_id:selected.id});
        document.querySelector('[data-tab-target="chats"]')?.click();
        document.querySelector('[data-chat-view-target="customer"]')?.click();
        await showAdminChat(selected.id);
        void loadCaliChats();
      } catch(error) {
        say(error.message?.includes('connected_customer_required')?'Cette commande nécessite un compte client pour le tchat.':'Impossible d’ouvrir le tchat de cette commande. Actualise la liste et réessaie.',true);
      } finally { button.disabled=false; }
      return;
    }
    if(action==='delete')return openCaliRemoval(selected);
    if(action==='hold')window.openOrderHold({order:operationalOrder?.id||null,reference:selected.external_reference,label:selected.external_reference});

    else if(action==='validate'||action==='refuse')openAdminWorkflow({type:'cali_decision',id:selected.id,decision:action==='validate'?'validated':'refused',title:action==='validate'?'Valider la commande CALI29':'Refuser la commande CALI29',description:action==='validate'?`Confirme la validation de ${selected.external_reference}. La commande pourra ensuite être affectée à une tournée.`:`Indique le motif du refus pour ${selected.external_reference}.`,noteHidden:action==='validate',noteRequired:action==='refuse',confirmLabel:action==='validate'?'Confirmer la validation':'Enregistrer le refus'});
    else if(action==='archive')openAdminWorkflow({type:'archive_cali29',id:selected.id,title:'Supprimer cette commande de la file',description:`La commande ${selected.external_reference} sera retirée de la file active. Son motif restera consultable dans l’historique.`,noteRequired:true,confirmLabel:'Confirmer la suppression'});
    else if(action==='status'&&operationalOrder)openAdminWorkflow({type:'admin_order_status',id:operationalOrder.id,expected:operationalOrder.expected_total,collected:operationalOrder.collected_amount,title:`Modifier le statut · ${selected.external_reference}`,description:'Choisis le statut à appliquer. Les mouvements de stock et de caisse seront recalculés et historisés.',noteRequired:true});
    else if(action==='assign'){document.querySelector('[data-tab-target="orders"]')?.click();document.querySelector('[data-order-view-target="assign"]')?.click();document.getElementById('assignOrder')?.scrollIntoView({behavior:'smooth',block:'center'});say(`Commande ${selected.external_reference} prête à être affectée dans « Commandes ».`);}
  });

  async function syncCaliStatus(){
    try{
      await currentAuthSession();
      let {data,error}=await db.functions.invoke('sync-cali29-status',{body:{}});
      const status=error?.status||error?.context?.status;
      if(error&&status===401){
        await currentAuthSession(true);
        ({data,error}=await db.functions.invoke('sync-cali29-status',{body:{}}));
      }
      if(error)throw error;
      const state=document.getElementById('caliSyncState');
      if(state)state.textContent=data?.failed?`${data.failed} statut(s) en attente de nouvel essai.`:data?.pending?`${data.pending} statut(s) restent à synchroniser.`:data?.superseded?`${data.superseded} ancien(s) statut(s) ignoré(s) : une mise à jour plus récente est déjà reçue.`:'Statuts CALI29 synchronisés.';
      if(data?.failed)console.warn('Synchronisation CALI29: certains changements restent dans la file et seront réessayés.',data);
      return data;
    }catch(error){const state=document.getElementById('caliSyncState');if(state)state.textContent='Synchronisation indisponible · les changements restent en attente.';console.warn('Synchronisation différée des statuts CALI29; la file durable sera reprise au prochain rafraîchissement.',error);return null;}
  }

  document.getElementById('caliOrdersTable').addEventListener('click',event=>{
    const button=event.target.closest('[data-open-cali-order]');
    if(button)openCaliOrderDetail(button.dataset.openCaliOrder);
  });
  document.getElementById('refreshCaliOrders').addEventListener('click', loadCaliOrders);

  async function showShopState(list,products){
    const boxes=[...list.querySelectorAll('[data-shop-state]')];
    const {data,error}=await db.functions.invoke('admin-availability',{body:{action:'list'}});
    for(const box of boxes){
      if(!box.isConnected)continue;
      const p=products.find(x=>x.id===box.dataset.shopState);
      const label=box.querySelector('small');
      if(error||!Array.isArray(data)){label.textContent='CALI29 · Indisponible, actualisez';continue}
      const matches=data.filter(x=>x.name===p?.name);
      if(matches.length!==1){label.textContent='CALI29 · Correspondance à vérifier';continue}
      const btn=document.createElement('button');
      btn.type='button';btn.className='secondary-btn';
      btn.style.cssText='width:100%;min-height:46px;margin-top:6px;white-space:normal';
      box.append(btn);
      let sold=matches[0].sold_out;
      function paint(){
        label.textContent=sold?'CALI29 · Épuisé':'CALI29 · Disponible';
        btn.textContent=sold?'Remettre en vente':'Marquer épuisé';
        btn.disabled=false;
      }
      paint();
      btn.onclick=async()=>{
        if(!confirm(btn.textContent+' sur CALI29 — '+p.name+' ? Le stock physique reste inchangé.'))return;
        btn.disabled=true;
        const {data:result,error:failure}=await db.functions.invoke('admin-availability',{body:{action:'set',id:p.id,sold_out:!sold}});
        if(failure||result?.sold_out!==!sold){label.textContent='Changement non confirmé. Actualisez le catalogue.';return}
        sold=result.sold_out;paint();
      };
    }
  }
  async function loadProducts() {
    const list=document.getElementById('productsList');
    const {data,error}=await db.from('products').select('id,name,unit,default_price,active').order('name').limit(300);
    if(error){list.innerHTML='<li>Lecture du catalogue impossible.</li>'; throw error;}
    const {data:costRows,error:costError}=await db.rpc('admin_list_product_costs');
    if(costError){list.innerHTML='<li>Lecture des coûts d’achat impossible.</li>'; throw costError;}
    const productCosts=new Map((costRows||[]).map(row=>[row.product_id,row.purchase_cost_per_unit_cents]));
    productCatalog=(data||[]).map(product=>({...product,purchase_cost_per_unit_cents:productCosts.get(product.id)??null}));

    const {data:centralRows,error:stockError}=await db
      .from('stock_balances')
      .select('product_id,quantity_on_hand,quantity_reserved')
      .eq('location','central');

    if(stockError){
      console.error('Lecture des quantités du catalogue impossible :',stockError);
      throw stockError;
    }

    const centralQuantities=new Map((centralRows||[]).map(row=>[
      row.product_id,
      Math.max(0,Number(row.quantity_on_hand||0)-Number(row.quantity_reserved||0))
    ]));

    list.innerHTML=productCatalog.length?productCatalog.map(p=>{
      const quantity=centralQuantities.get(p.id)||0;
      const formatted=quantity.toLocaleString('fr-FR',{maximumFractionDigits:3});

      const purchaseCost=p.purchase_cost_per_unit_cents==null?'':(Number(p.purchase_cost_per_unit_cents)/100).toFixed(2);
      return `<li class="admin-product-row">
        <div class="admin-product-summary"><strong>${escape(p.name)}</strong><small>${formatted} ${escape(p.unit)} en réserve générale</small></div>
        <div class="admin-product-actions">
          <div data-shop-state="${escape(p.id)}"><small role="status">CALI29 · Vérification…</small></div>
          <label class="product-cost-field">Prix de fourniture € / ${escape(p.unit)}<input type="number" min="0.01" step="0.01" inputmode="decimal" value="${Number(p.default_price||0)>0?(Number(p.default_price)/100).toFixed(2):''}" placeholder="À renseigner" data-supply-price-for="${escape(p.id)}"></label>
          <button class="secondary-btn" type="button" data-save-supply-price="${escape(p.id)}">Enregistrer le tarif</button>
          <label class="product-cost-field">Achat € / ${escape(p.unit)}<input type="number" min="0" step="0.01" inputmode="decimal" value="${escape(purchaseCost)}" placeholder="À renseigner" data-purchase-cost-for="${escape(p.id)}"></label>
          <button class="secondary-btn" type="button" data-save-purchase-cost="${escape(p.id)}">Enregistrer</button>
          ${p.active?`<button class="text-btn" type="button" data-restock-product="${escape(p.id)}">Ajouter du stock</button>`:'<small>Produit inactif</small>'}
        </div>
      </li>`;
    }).join(''):'<li>Aucun produit au catalogue.</li>';

    void showShopState(list,productCatalog);
    const restockSelect=document.getElementById('catalogueRestockProduct');
    restockSelect.innerHTML=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('')||'<option value="">Aucun produit actif</option>';

    const stockProductSelect=document.getElementById('stockProduct');
    const stockProductPrevious=stockProductSelect.value;
    stockProductSelect.innerHTML=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('')||'<option value="">Aucun produit actif</option>';
    if(productCatalog.some(p=>p.id===stockProductPrevious&&p.active))stockProductSelect.value=stockProductPrevious;

    const chartSelect=document.getElementById('stockChartProduct');
    const chartPrevious=chartSelect.value;
    chartSelect.innerHTML=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('')||'<option value="">Aucun produit actif</option>';
    if(chartPrevious&&productCatalog.some(p=>p.id===chartPrevious&&p.active))chartSelect.value=chartPrevious;
    if(stockRows.length)renderStockChart();

    refreshOrderLinesOptions();
  }

  let driverCashListGeneration=0;
  async function loadDrivers() {
    const generation=++driverCashListGeneration;
    const list=document.getElementById('driversList');
    const {data,error}=await db.from('profiles').select('id,full_name,username,active').eq('role','driver').order('full_name').limit(200);
    if(error){list.innerHTML='<li>Lecture des livreurs impossible.</li>'; throw error;}
    const drivers=data||[];
    driversCache=drivers.filter(d=>d.active);
    document.getElementById('statDrivers').textContent=drivers.filter(d=>d.active).length;
    list.innerHTML=drivers.length?drivers.map(d=>`<li class="driver-list-item"><button type="button" class="driver-list-card" data-driver-detail="${escape(d.id)}" aria-label="Ouvrir la fiche de ${escape(d.full_name)}"><span class="driver-list-identity"><span class="driver-card-heading"><strong>${escape(d.full_name)}</strong><i class="${d.active?'is-active':'is-inactive'}">${d.active?'Actif':'Inactif'}</i></span><small>${escape(d.username || 'Ancien compte e-mail')}</small></span><span class="driver-list-cash"><small>En caisse</small><strong data-driver-cash>Chargement…</strong></span></button></li>`).join(''):'<li>Aucun profil livreur.</li>';
    const options=driversCache.map(d=>`<option value="${escape(d.id)}">${escape(d.full_name)}</option>`).join('');
    ['tourDriver','assignDriver'].forEach(id=>{
      const select=document.getElementById(id);
      if(id==='assignDriver'&&(assignmentDraftActive||assignmentForm?.contains(document.activeElement)))return;
      const previous=select.value;
      select.innerHTML=`<option value="" disabled selected>${driversCache.length?'Choisir un livreur':'Aucun livreur actif'}</option>${options}`;
      if(driversCache.some(d=>d.id===previous))select.value=previous;
    });
    const stockDriverSelect=document.getElementById('stockDriver');
    const stockDriverPrevious=stockDriverSelect.value;
    stockDriverSelect.innerHTML=`<option value="" disabled selected>${driversCache.length?'Choisir un livreur':'Aucun livreur actif'}</option>${options}`;
    if(driversCache.some(d=>d.id===stockDriverPrevious))stockDriverSelect.value=stockDriverPrevious;
    refreshTourOptions();
    // Use the same authoritative balance calculation as the individual driver sheet.

    for(let i=0;i<drivers.length;i+=8){
      const batch=drivers.slice(i,i+8);
      const results=await Promise.all(batch.map(async d=>{
        try{const r=await db.rpc('admin_get_driver_cash_snapshot',{p_driver_id:d.id});return {id:d.id,value:r.error?null:r.data?.balance_cents};}
        catch{return {id:d.id,value:null};}
      }));
      if(generation!==driverCashListGeneration)return;
      for(const r of results){
        const node=list.querySelector(`[data-driver-detail="${CSS.escape(r.id)}"] [data-driver-cash]`);
        const value=r.value==null?NaN:Number(r.value);
        if(!Number.isFinite(value)){if(node)node.textContent='Indisponible';}
        else{if(node)node.textContent=euros(value);}
      }
    }
    if(generation!==driverCashListGeneration)return;

  }

  let selectedDriverId=null;
  const driverDetail=document.getElementById('driverDetail');
  const cashTypeLabel={collection:'Encaissement',opening_balance:'Solde initial',remittance:'Remise reçue',expense:'Dépense',adjustment:'Correction de caisse',refund:'Remboursement',payout:'Paiement depuis la caisse'};
  const payrollTypeLabel={deduction:'Régularisation',salary:'Salaire acquis',bonus:'Prime exceptionnelle',payment:'Paiement versé'};
  const payrollPeriodLabel=(start,end)=>start&&end?`${new Intl.DateTimeFormat('fr-FR',{dateStyle:'short'}).format(new Date(`${start}T12:00:00`))} → ${new Intl.DateTimeFormat('fr-FR',{dateStyle:'short'}).format(new Date(`${end}T12:00:00`))}`:'—';
  async function loadAllCashEntries(driverId){
    const rows=[];let offset=0;const pageSize=1000;
    while(true){
      const {data,error}=await db.from('cash_entries').select('id,order_id,entry_type,amount,note,created_at')
        .eq('driver_id',driverId).order('created_at',{ascending:false}).order('id',{ascending:false})
        .range(offset,offset+pageSize-1);
      if(error)return {data:null,error};
      rows.push(...(data||[]));
      if(!data||data.length<pageSize)break;
      offset+=pageSize;
    }
    return {data:rows,error:null};
  }
  const signedCashAmount=entry=>{
    const amount=Number(entry.amount)||0;
    if(['remittance','expense','refund','payout'].includes(entry.entry_type))return `−${euros(Math.abs(amount))}`;
    return `${amount>0?'+':''}${euros(amount)}`;
  };

  function renderDriverStock(host,stock,driver){
    const modal=document.getElementById('stockSheet');
    const fmt=(r,n)=>Number(n).toLocaleString('fr-FR',{maximumFractionDigits:3})+' '+escape(displayOrderUnit(r.products?.unit||''));
    const available=r=>Number(r.quantity_on_hand)-Number(r.quantity_reserved);
    host.innerHTML=stock.map((r,i)=>`<button type="button" class="stock-line" data-index="${i}" aria-haspopup="dialog"><span>${escape(r.products?.name||'Produit')}${Number(r.quantity_reserved)?`<small>Réservé · ${fmt(r,r.quantity_reserved)}</small>`:''}</span><b>${fmt(r,available(r))}</b> ›</button>`).join('')||'Aucun stock attribué.';
    host.onclick=async event=>{
      const btn=event.target.closest('.stock-line');
      if(!btn||driver!==selectedDriverId)return;
      const r=stock[btn.dataset.index];
      const id=r.product_id;
      modal.innerHTML=`<form method="dialog"><button class="secondary-btn">Fermer</button></form><small>${escape(document.getElementById('driverDetailName').textContent)}</small><h2 id="sheetTitle">${escape(r.products?.name)}</h2>
      <p>En main <b>${fmt(r,r.quantity_on_hand)}</b> · Réservé <b>${fmt(r,r.quantity_reserved)}</b></p>
      <p>Disponible <b>${fmt(r,available(r))}</b></p>
      <h3>Commandes ouvertes</h3><section>Chargement…</section>
      <details><summary>Historique du produit</summary><div>Chargement…</div></details>`;
      const section=modal.querySelector('section'),history=modal.querySelector('details div');
      modal.showModal();
      const [orders,moves]=await Promise.all([
        db.from('orders').select('id,order_number,external_reference,status,order_items!inner(product_id,quantity)').eq('assigned_driver_id',driver).eq('order_items.product_id',id).in('source_system',['tourneo','cali29']).in('status',['assigned','in_delivery']),
        db.rpc('admin_restock_history',{p_driver:driver})
      ]);
      let total=0;
      section.innerHTML=orders.error?'Vérification indisponible.':(orders.data||[]).map(o=>{
        const qty=o.order_items.reduce((n,x)=>n+Number(x.quantity),0);
        total+=qty;
        return `<article data-recap-row>${recapLink(o.id,(o.external_reference||'TOURNEO')+' · #'+o.order_number)}<br>${o.status==='assigned'?'Affectée':'En livraison'} · ${fmt(r,qty)}</article>`;
      }).join('')||'Aucune commande ouverte.';
      if(!orders.error&&Math.abs(total-Number(r.quantity_reserved))>0.0005)section.innerHTML+='<p role="alert">Écart à vérifier · commandes ouvertes '+fmt(r,total)+'</p>';
      const labels={sale:'Vente',return:'Retour',replenishment:'Réassort',release:'Libération',adjustment:'Correction',reservation:'Réservation'};
      if(section.isConnected&&modal.open){
        if(orders.error)say('Vérification des réservations indisponible.',true);
        else if(section.querySelector('[role=alert]')){
          section.querySelector('[role=alert]').removeAttribute('role');
          say('Écart de réservation · '+r.products.name+' · '+fmt(r,r.quantity_reserved)+' réservés pour '+fmt(r,total)+' en commandes ouvertes.',true);
        }
      }
      history.innerHTML=moves.error?'Historique indisponible.':moves.data.filter(x=>x.product===id).map(x=>`<article>${date(x.at)} · ${escape(labels[x.kind]||x.kind)} ${x.order?'#'+escape(x.order):''} · ${fmt(r,x.qty)}<br><small>${escape(x.note||'')}</small></article>`).join('')||'Aucun mouvement.';
    };
  }
  let stockRevision=0;
  async function stockHistory(driver){
    const revision=++stockRevision,box=document.getElementById('restockLog');
    box.textContent='Chargement…';
    const {data:rows,error}=await db.rpc('admin_restock_history',{p_driver:driver});
    if(revision!==stockRevision)return;
    if(error){box.textContent='Historique indisponible.';return;}
    const names={replenishment:'Réassort',return:'Retour',adjustment:'Correction',sale:'Vente',reservation:'Réservation',release:'Libération'};
    const products=new Map(rows.map(r=>[r.product,r.name]));
    const options=map=>[...map].map(([id,name])=>`<option value="${escape(id)}">${escape(name)}</option>`).join('');
    box.innerHTML=`<div class="admin-form"><label>Produit<select><option value="">Tous les produits</option>${options(products)}</select></label>
    <label>Mouvements<select><option value="">Tous les mouvements</option>${options(Object.entries(names))}</select></label>
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px"><label>Du<input style="min-width:0;width:100%" type="date"></label><label>Au<input style="min-width:0;width:100%" type="date"></label></div>
    <p aria-live="polite"></p><div style="max-height:52vh;overflow:auto;overflow-wrap:anywhere"></div></div>`;
    const [product,kind,from,to]=box.querySelectorAll('select,input'),summary=box.querySelector('p'),list=summary.nextElementSibling;
    const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'});
    const stamp=new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Paris'});
    function draw(){
      const filtered=rows.filter(r=>{
        const date=day.format(new Date(r.at));
        return (!product.value||product.value===r.product)&&(!from.value||date>=from.value)&&(!to.value||date<=to.value);
      });
      const totals=new Map();
      for(const r of filtered.filter(r=>r.kind==='replenishment')){
        totals.set(r.unit,(totals.get(r.unit)||0)+Number(r.qty));
      }
      summary.textContent='Réassorts bruts avant retours · '+([...totals].map(([u,n])=>n.toLocaleString('fr-FR')+' '+displayOrderUnit(u)).join(' · ')||'0');
      list.innerHTML=filtered.filter(r=>!kind.value||kind.value===r.kind).map(r=>{
        const reversed=r.reversed||rows.some(x=>x.kind==='return'&&x.note?.includes(r.id));
        return `<article style="padding:14px 0;border-top:1px solid #354258"><small>${stamp.format(new Date(r.at))} · ${escape(names[r.kind]||r.kind)} ${r.order?'#'+escape(r.order):''}</small>
        <div><strong>${escape(r.name)} · ${escape(r.qty)} ${escape(displayOrderUnit(r.unit))}</strong></div>
        <small>${escape(r.note||'')}</small>
        ${r.kind==='replenishment'?(reversed?' · Annulé':`<button type="button" class="secondary-btn" style="min-height:44px" data-reverse="${escape(r.id)}">Annuler ce réassort</button>`):''}</article>`;
      }).join('')||'Aucun mouvement sur cette période.';
      list.scrollTop=0;
    }
    box.onchange=draw;draw();
    list.onclick=async event=>{
      const button=event.target.closest('[data-reverse]');
      if(!button||driver!==selectedDriverId)return;
      const r=rows.find(x=>x.id===button.dataset.reverse);
      const reason=prompt('Motif de la correction (120 caractères maximum)')?.trim();
      if(!reason||reason.length>120)return say('Indique un motif de 1 à 120 caractères.',true);
      if(!confirm('Annuler le réassort du '+stamp.format(new Date(r.at))+' et retourner '+r.qty+' '+displayOrderUnit(r.unit)+' de '+r.name+' de '+document.getElementById('driverDetailName').textContent+' au stock central ?'))return;
      button.disabled=true;
      const {error}=await db.rpc('admin_reverse_restock',{p_driver:driver,p_movement:r.id,p_reason:reason});
      if(error){button.disabled=false;return say(error.message.includes('insufficient_available')?'Stock disponible insuffisant. Vérifie les ventes et réservations.':'Annulation refusée. Actualise l’historique.',true);}
      if(driver===selectedDriverId)await Promise.all([loadDriverDetail(driver),loadCentralStock()]);
      say('Retour au stock central enregistré.');
    };
  }
  async function loadDriverDetail(driverId){
    if(!driverId)return;
    const driver=driversCache.concat([]).find(d=>d.id===driverId) || (await db.from('profiles').select('id,full_name,username,active').eq('id',driverId).maybeSingle()).data;
    if(!driver)return say('Livreur introuvable.',true);
    selectedDriverId=driverId;
    driverDetail.hidden=false;
    document.getElementById('driverDetailEmpty').hidden=true;
    document.dispatchEvent(new CustomEvent('admin:select-subview',{detail:{group:'drivers',view:'detail'}}));
    document.getElementById('driverDetailName').textContent=driver.full_name||'Livreur';
    document.getElementById('driverDetailUsername').textContent=(driver.username||'Compte e-mail')+' · '+(driver.active?'Actif':'Inactif');
    document.getElementById('toggleDriverActive').textContent=driver.active?'Désactiver le compte':'Réactiver le compte';
    document.getElementById('driverStartInternalChat').disabled=!driver.active;

    void stockHistory(driverId);
    const stockBody=document.getElementById('driverDetailStock');
    const cashBody=document.getElementById('driverDetailCash');
    const closuresBody=document.getElementById('driverDetailClosures');

    stockBody.textContent='Chargement…';
    cashBody.innerHTML='<p class="admin-note">Chargement…</p>';
    document.getElementById('driverCashSidebarBalance').textContent='—';
    closuresBody.innerHTML='<tr><td colspan="5">Chargement…</td></tr>';

    const [stockRes,cashRes,ordersRes,closuresRes,payrollRes,cashSnapshotRes]=await Promise.all([
      db.from('stock_balances').select('product_id,quantity_on_hand,quantity_reserved,products(name,unit)').eq('driver_id',driverId).order('updated_at',{ascending:false}),
      loadAllCashEntries(driverId),
      db.from('orders').select('id',{count:'exact',head:true}).eq('assigned_driver_id',driverId).eq('status','delivered'),
      db.from('tour_closures').select('expected_cash,actual_cash,received_cash,variance,status,submitted_at').eq('driver_id',driverId).order('submitted_at',{ascending:false}).limit(15),
      db.rpc('admin_get_driver_payroll',{p_driver_id:driverId}),
      db.rpc('admin_get_driver_cash_snapshot',{p_driver_id:driverId})
    ]);

    if(stockRes.error||cashRes.error||ordersRes.error||closuresRes.error||cashSnapshotRes.error){
      say('Certaines données de la fiche sont inaccessibles. Vérifie les droits de lecture Supabase.',true);
      return;
    }

    const stock=stockRes.data||[];
    const cash=cashRes.data||[];
    const closures=closuresRes.data||[];

    const stockAdjustmentProduct=document.querySelector('#driverStockAdjustmentForm [name="product_id"]');
    if(stockAdjustmentProduct){
      const currentByProduct=new Map(stock.map(row=>[row.product_id,row]));
      stockAdjustmentProduct.innerHTML='<option value="" disabled>Choisir un produit</option>'+productCatalog.filter(product=>product.active).map(product=>{
        const current=currentByProduct.get(product.id);
        const onHand=current?` · en main ${Number(current.quantity_on_hand).toLocaleString('fr-FR',{maximumFractionDigits:3})}`:' · aucun stock';
        return `<option value="${escape(product.id)}">${escape(product.name)} ${escape(product.unit)}${onHand}</option>`;
      }).join('');
      if(stockAdjustmentProduct.options.length>1)stockAdjustmentProduct.selectedIndex=1;
    }

    renderDriverStock(stockBody,stock,driverId);

    document.getElementById('driverCashTotal').textContent=euros(cashSnapshotRes.data?.balance_cents);
    document.getElementById('driverCashSidebarBalance').textContent=euros(cashSnapshotRes.data?.balance_cents);
    document.getElementById('driverDeliveredCount').textContent=ordersRes.count||0;
    document.getElementById('driverPendingClosures').textContent=closures.filter(c=>c.status==='submitted').length;
    const openingForm=document.getElementById('driverCashOpeningForm');
    const openingSet=Boolean(cashSnapshotRes.data?.opening_balance_set);
    const openingAvailable=Boolean(cashSnapshotRes.data?.opening_balance_available);
    openingForm.elements.amount.disabled=openingSet||!openingAvailable;
    openingForm.elements.note.disabled=openingSet||!openingAvailable;
    openingForm.querySelector('button[type="submit"]').disabled=openingSet||!openingAvailable;
    document.getElementById('driverCashOpeningStatus').textContent=openingSet
      ? 'Solde initial déjà enregistré. Les ajustements suivants restent historisés séparément.'
      : openingAvailable
        ? 'Aucun mouvement enregistré : tu peux définir le solde de départ une seule fois.'
        : 'La caisse a déjà un historique. Utilise une correction pour la mettre au bon solde sans fausser les mouvements passés.';

    const cashOrderNumbers=new Map(ordersCache.map(o=>[o.id,o.order_number]));
    cashBody.innerHTML=cash.length?cash.map(c=>`<article class="driver-cash-entry" ${c.order_id?'data-recap-row':''}><div>${c.order_id?recapLink(c.order_id,(cashTypeLabel[c.entry_type]||c.entry_type)+' · Commande'+(cashOrderNumbers.has(c.order_id)?' #'+cashOrderNumbers.get(c.order_id):'')):'<strong>'+escape(cashTypeLabel[c.entry_type]||c.entry_type)+'</strong>'}<small>${date(c.created_at)}</small></div><b>${signedCashAmount(c)}</b>${c.note?`<p>${escape(c.note)}</p>`:''}</article>`).join(''):'<p class="admin-note">Aucun mouvement financier enregistré.</p>';

    closuresBody.innerHTML=closures.length?closures.map(c=>`<tr><td>${date(c.submitted_at)}</td><td>${euros(c.expected_cash)}</td><td>${euros(c.actual_cash)}</td><td>${c.received_cash===null?'—':euros(c.received_cash)}</td><td>${c.status==='submitted'?'À contrôler':c.status==='approved'?'Validée':'Renvoyée'}</td></tr>`).join(''):'<tr><td colspan="5">Aucune clôture enregistrée.</td></tr>';

    const payroll=payrollRes.data;
    const payrollBody=document.getElementById('driverDetailPayroll');
    if(payrollRes.error||!payroll){
      payrollBody.innerHTML='<tr><td colspan="5">Suivi indisponible : applique la migration de rémunération.</td></tr>';
      document.getElementById('driverPayrollTotalDue').textContent='—';
      document.getElementById('driverPayrollTotalPaid').textContent='—';
      document.getElementById('driverPayrollMonthlySalary').textContent='—';
      document.getElementById('driverPayrollPeriod').textContent='—';
      document.getElementById('driverPayrollPeriodDue').textContent='—';
    }else{
      document.getElementById('driverPayrollMonthlySalary').textContent=payroll.configured?euros(payroll.salary_monthly_cents??payroll.salary_per_period_cents):'Non configuré';
      document.getElementById('driverPayrollTotalPaid').textContent=euros(payroll.total_paid_cents);
      document.getElementById('driverPayrollTotalDue').textContent=euros(payroll.total_due_cents);
      document.getElementById('driverPayrollPeriod').textContent=payrollPeriodLabel(payroll.current_period_start,payroll.current_period_end);
      document.getElementById('driverPayrollPeriodDue').textContent=euros(payroll.current_period_due_cents);
      const settingsForm=document.getElementById('driverPayrollSettingsForm');
      settingsForm.elements.salary_monthly.value=payroll.configured&&payroll.salary_monthly_cents?Number(payroll.salary_monthly_cents)/100:'';
      settingsForm.elements.anchor_date.value=payroll.anchor_date||new Date().toLocaleDateString('sv-SE');
      settingsForm.elements.anchor_date.readOnly=Boolean(payroll.anchor_locked);
      document.getElementById('driverPayrollSettingsNote').textContent=payroll.anchor_locked
        ? 'Le salaire modifié s’appliquera aux périodes à venir. La date de début est verrouillée car l’historique a commencé.'
        : 'Le salaire est acquis par cycle mensuel. La date de début reste modifiable jusqu’à la première période.';
      payrollBody.innerHTML=payroll.entries?.length?payroll.entries.map(entry=>{
        const label=entry.entry_type==='payment'&&entry.payment_source==='cash'?'Paiement depuis la caisse':entry.entry_type==='payment'&&entry.payment_source==='external'?'Paiement externe':entry.entry_type==='payment'&&entry.payment_source==='historical'?'Paiement antérieur':entry.entry_type==='bonus'&&entry.bonus_source==='cash'?'Prime depuis la caisse':entry.entry_type==='bonus'&&entry.bonus_source==='external'?'Prime versée à l’extérieur':payrollTypeLabel[entry.entry_type]||entry.entry_type;
        const amountPrefix=['payment','deduction'].includes(entry.entry_type)?'−':entry.entry_type==='salary'?'+':'';
        return `<tr><td>${date(entry.created_at)}</td><td>${escape(label)}</td><td>${escape(payrollPeriodLabel(entry.period_start,entry.period_end))}</td><td>${amountPrefix}${euros(entry.amount_cents)}</td><td>${escape(entry.note||'—')}</td></tr>`;
      }).join(''):'<tr><td colspan="5">Aucun mouvement de rémunération.</td></tr>';
    }
  }

  document.getElementById('driverPayrollSettingsForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!selectedDriverId)return say('Sélectionne d’abord un livreur.',true);
    const form=event.currentTarget,values=Object.fromEntries(new FormData(form)),button=form.querySelector('button[type="submit"]');
    button.disabled=true;
    try{
      const {error}=await db.rpc('admin_set_driver_payroll',{p_driver_id:selectedDriverId,p_salary_per_period:Number(values.salary_monthly),p_anchor_date:values.anchor_date});
      if(error)return say(error.message?.includes('payroll_anchor_locked')?'La date de début ne peut plus changer après la première période. Le salaire mensuel, lui, peut être modifié.':'Paramètres de rémunération non enregistrés. Vérifie la date et la migration.',true);
      say('Paramètres de rémunération enregistrés.');
      await loadDriverDetail(selectedDriverId);
    }catch(error){console.error(error);say('Paramètres de rémunération non enregistrés : connexion indisponible.',true);}
    finally{button.disabled=false;}
  });

  document.getElementById('driverPayrollMovementForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!selectedDriverId)return say('Sélectionne d’abord un livreur.',true);
    const form=event.currentTarget,values=Object.fromEntries(new FormData(form)),button=form.querySelector('button[type="submit"]');
    button.disabled=true;
    try{
    if(values.entry_type==='deduction'){
      if(!values.note.trim())return say('Indique le motif de la régularisation.',true);
      if(!confirm('Déduire '+euros(Math.round(Number(values.amount)*100))+' de la période en cours sans mouvement de caisse ?\n'+values.note.trim()))return;
    }
    if(values.entry_type==='payment'||(values.entry_type==='bonus'&&values.paid_from_cash==='true')){
      const {data:openTours,error:openToursError}=await db.from('tours').select('id,status')
        .eq('driver_id',selectedDriverId).in('status',['planned','in_progress','submitted']).limit(1);
      if(openToursError){console.error('Vérification de tournée avant paiement impossible:',openToursError);return say('Paiement suspendu : impossible de vérifier si une tournée est encore ouverte.',true);}
      if(openTours?.length)return say('Paiement impossible tant que ce livreur a une tournée ouverte. Clôture d’abord la tournée et enregistre la remise de caisse.',true);
    }
    const {error}=await db.rpc('admin_record_driver_payroll_movement',{
      p_driver_id:selectedDriverId,p_entry_type:values.entry_type,p_amount:Number(values.amount),p_note:values.note||'',
      p_paid_from_cash:values.paid_from_cash==='true',p_action_id:form.dataset.actionId||(form.dataset.actionId=crypto.randomUUID())
    });
    button.disabled=false;
    if(error){
      if(error.message?.includes('driver_has_open_tour'))return say('Versement depuis la caisse impossible tant que ce livreur a une tournée ouverte. Clôture d’abord la tournée et enregistre la remise de caisse.',true);
      if(error.message?.includes('insufficient_driver_cash'))return say('Versement refusé : le solde de caisse du livreur est insuffisant.',true);
      if(error.message?.includes('payment_exceeds_payroll_due'))return say('Paiement refusé : le montant dépasse ce qui reste à lui verser.',true);
      if(error.message?.includes('payroll_not_configured'))return say('Enregistre d’abord la date de début et le salaire de ce livreur.',true);
      if(error.message?.includes('payroll_allocation_failed'))return say('Paiement refusé : le grand livre contient une période à réconcilier. Aucun mouvement n’a été enregistré.',true);
      return say('Mouvement de rémunération non enregistré. Vérifie la migration et le montant.',true);
    }
    delete form.dataset.actionId;
    form.reset();
    form.elements.entry_type.dispatchEvent(new Event('change'));
    await loadDriverDetail(selectedDriverId);
    if(values.entry_type==='deduction'){
      say('Régularisation déduite de la période en cours.');
      await loadNetProfit();
      return;
    }
    say(values.entry_type==='bonus'?(values.paid_from_cash==='true'?'Prime enregistrée séparément du salaire et débitée de la caisse.':'Prime enregistrée séparément du salaire, en versement externe.'):(values.paid_from_cash==='true'?'Paiement enregistré, réparti sur les périodes les plus anciennes et déduit de la caisse.':'Paiement externe enregistré et réparti sur les périodes les plus anciennes.'));
    }catch(error){console.error(error);say('Mouvement de rémunération non enregistré : connexion indisponible.',true);}
    finally{button.disabled=false;}
  });

  document.getElementById('driverPayrollMovementForm').elements.entry_type.addEventListener('change',event=>{
    const select=document.getElementById('driverPayrollPaymentSource');
    const deduction=event.currentTarget.value==='deduction';
    const form=event.currentTarget.form;
    delete form.dataset.actionId;
    select.disabled=deduction;
    select.closest('label').style.display=deduction?'none':'';
    form.elements.note.required=deduction;
    form.elements.note.placeholder=deduction?'Motif obligatoire · visible par le livreur':'Ex. prime exceptionnelle';
    if(deduction){
      document.getElementById('driverPayrollMovementHelp').textContent='Déduction unique sur la période en cours. Motif obligatoire et visible par le livreur. La caisse et le salaire mensuel restent inchangés.';
      return;
    }
    const isBonus=event.currentTarget.value==='bonus';
    select.closest('label').querySelector('span').textContent=isBonus?'Mode de versement de la prime':'Origine du paiement';
    document.getElementById('driverPayrollMovementHelp').textContent=isBonus
      ?'La prime est suivie à part du salaire restant dû. Choisis si elle est versée depuis la caisse du livreur ou à l’extérieur.'
      :'Le paiement réduit le salaire restant dû. La caisse est débitée uniquement si tu choisis un versement depuis la caisse du livreur.';
  });

  async function manageDriver(payload){
    const {data,error}=await db.functions.invoke('admin-manage-driver',{body:payload});
    if(error){
      console.error(error);
      let msg='Opération impossible. Vérifie le déploiement de admin-manage-driver.';
      try{
        const d=await error.context?.json?.();
        if(d?.error==='admin_required')msg='Droits administrateur requis.';
        else if(d?.error==='invalid_password')msg='Le mot de passe doit contenir entre 10 et 72 caractères.';
      }catch{}
      say(msg,true);
      return false;
    }
    return !!data?.success;
  }

  document.getElementById('driversList').addEventListener('click',event=>{
    const b=event.target.closest('[data-driver-detail]');
    if(b){
      loadDriverDetail(b.dataset.driverDetail);
      document.getElementById('driverInventory').open=true;
      const title=document.getElementById('driverDetailName');
      title.focus({preventScroll:true});title.scrollIntoView({block:'start',behavior:'instant'});
    }
  });

  document.getElementById('closeDriverDetail').addEventListener('click',()=>{
    driverDetail.hidden=true;
    document.getElementById('driverDetailEmpty').hidden=false;
    selectedDriverId=null;
    document.dispatchEvent(new CustomEvent('admin:select-subview',{detail:{group:'drivers',view:'list'}}));
  });

  document.getElementById('driverCashOpeningForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!selectedDriverId)return say('Sélectionne d’abord un livreur.',true);
    const form=event.currentTarget,values=Object.fromEntries(new FormData(form)),button=form.querySelector('button[type="submit"]');
    button.disabled=true;
    try{
    const {error}=await db.rpc('admin_set_driver_initial_cash',{
      p_driver_id:selectedDriverId,p_amount:Number(values.amount),p_note:values.note||'',p_action_id:form.dataset.actionId||(form.dataset.actionId=crypto.randomUUID())
    });
    if(error){if(error.message?.includes('initial_cash_already_set')){await loadDriverDetail(selectedDriverId);return say('Le solde initial est déjà enregistré. Utilise une correction pour le modifier.',true);}if(error.message?.includes('cash_opening_requires_empty_ledger')){await loadDriverDetail(selectedDriverId);return say('La caisse a déjà un historique. Utilise une correction pour définir le solde actuel.',true);}return say('Solde initial non enregistré. Vérifie le montant et la migration.',true);}
    delete form.dataset.actionId;form.reset();await loadDriverDetail(selectedDriverId);say('Solde initial enregistré dans la caisse et l’historique.');
    }catch(error){console.error(error);say('Solde initial non enregistré : connexion indisponible.',true);}
    finally{button.disabled=Boolean(form.elements.amount.disabled);}
  });

  document.getElementById('driverCashAdjustmentForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!selectedDriverId)return say('Sélectionne d’abord un livreur.',true);
    const form=event.currentTarget,values=Object.fromEntries(new FormData(form)),button=form.querySelector('button[type="submit"]');
    const amount=Number(values.amount)*(values.direction==='decrease'?-1:1);
    button.disabled=true;
    try{
    const {error}=await db.rpc('admin_adjust_driver_cash',{
      p_driver_id:selectedDriverId,p_amount:amount,p_note:values.note,p_action_id:form.dataset.actionId||(form.dataset.actionId=crypto.randomUUID())
    });
    if(error){if(error.message?.includes('insufficient_driver_cash'))return say('Correction refusée : elle ferait passer la caisse sous zéro.',true);return say('Correction non enregistrée. Vérifie le motif et la migration.',true);}
    delete form.dataset.actionId;form.reset();await loadDriverDetail(selectedDriverId);say('Correction enregistrée et ajoutée à l’historique.');
    }catch(error){console.error(error);say('Correction non enregistrée : connexion indisponible.',true);}
    finally{button.disabled=false;}
  });

  document.getElementById('driverStockAdjustmentForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!selectedDriverId)return say('Sélectionne d’abord un livreur.',true);
    const form=event.currentTarget,values=Object.fromEntries(new FormData(form));
    const quantity=Number(values.quantity);
    const note=String(values.note||'').trim();
    if(!Number.isFinite(quantity)||quantity<=0)return say('Saisis une quantité supérieure à zéro.',true);
    if(!note)return say('Ajoute un motif pour garder une trace de la correction.',true);
    const button=form.querySelector('button[type="submit"]');
    const driverId=selectedDriverId;
    button.disabled=true;
    try{
      const {error}=await db.rpc('admin_adjust_driver_stock',{
        p_driver_id:driverId,
        p_product_id:values.product_id,
        p_delta:quantity*(values.direction==='decrease'?-1:1),
        p_note:note,
        p_action_id:form.dataset.actionId||(form.dataset.actionId=crypto.randomUUID())
      });
      if(error){
        console.error('Correction stock livreur refusée :',error);
        if(error.message?.includes('stock_adjustment_below_reserved'))return say('Correction refusée : une partie de ce stock est réservée à une commande.',true);
        if(error.message?.includes('driver_stock_would_be_negative'))return say('Correction refusée : le livreur ne possède pas cette quantité disponible.',true);
        return say('Correction non enregistrée. Vérifie le produit, la quantité et la migration.',true);
      }
      delete form.dataset.actionId;
      form.reset();
      await Promise.all([loadDriverDetail(driverId),loadCentralStock()]);
      say('Stock du livreur corrigé. Le mouvement et son motif sont historisés.');
    }catch(error){
      console.error(error);
      say('Correction de stock non enregistrée : connexion indisponible.',true);
    }finally{button.disabled=false;}
  });

  document.getElementById('driverCashMovementForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!selectedDriverId)return say('Sélectionne d’abord un livreur.',true);
    const form=event.currentTarget;
    const values=Object.fromEntries(new FormData(form));
    const amount=Number(values.amount);
    if(!Number.isFinite(amount)||amount<=0)return say('Saisis un montant supérieur à zéro.',true);
    const driverId=selectedDriverId;
    const submit=form.querySelector('button[type="submit"]');
    submit.disabled=true;
    try{
      const {error}=await db.rpc('admin_record_driver_cash_movement',{
        p_driver_id:driverId,
        p_entry_type:values.entry_type,
        p_amount:amount,
        p_note:values.note||'',
        p_action_id:form.dataset.actionId||(form.dataset.actionId=crypto.randomUUID())
      });
      if(error){
        console.error('Mouvement financier livreur refusé :',error);
        if(error.message?.includes('insufficient_driver_cash')){
          await loadDriverDetail(driverId);
          return say('Solde insuffisant : aucun argent n’a été remis ou versé. Vérifie le solde de caisse affiché.',true);
        }
        return say('Mouvement non enregistré. Vérifie la migration des mouvements financiers et les droits administrateur.',true);
      }
      form.reset();
      delete form.dataset.actionId;
      await Promise.all([loadDriverDetail(driverId),loadDrivers()]);
      say(values.entry_type==='remittance'?'Remise enregistrée et déduite de la caisse du livreur.':'Prime / rémunération enregistrée et déduite de la caisse du livreur.');
    }catch(error){
      console.error('Erreur mouvement financier livreur :',error);
      say('Le mouvement financier n’a pas pu être enregistré.',true);
    }finally{
      submit.disabled=false;
    }
  });

  document.getElementById('editDriverName').addEventListener('click',async()=>{
    if(!selectedDriverId)return;
    const d=driversCache.find(x=>x.id===selectedDriverId);
    const name=prompt('Nom affiché du livreur :',d?.full_name||'');
    if(name===null||!name.trim())return;
    if(await manageDriver({action:'update_name',driver_id:selectedDriverId,full_name:name.trim()})){
      say('Nom du livreur modifié.');
      await loadDrivers();
      await loadDriverDetail(selectedDriverId);
    }
  });

  document.getElementById('resetDriverPassword').addEventListener('click',async()=>{
    if(!selectedDriverId)return;
    const password=prompt('Nouveau mot de passe (10 caractères minimum) :');
    if(password===null)return;
    if(password.length<10||password.length>72)return say('Le mot de passe doit contenir entre 10 et 72 caractères.',true);
    if(await manageDriver({action:'reset_password',driver_id:selectedDriverId,password})){
      say('Mot de passe réinitialisé. Transmets-le au livreur par un canal privé.');
    }
  });

  document.getElementById('toggleDriverActive').addEventListener('click',async()=>{
    if(!selectedDriverId)return;
    const d=driversCache.find(x=>x.id===selectedDriverId);
    const active=!d?.active;
    if(!confirm(active?'Réactiver ce compte livreur ?':'Désactiver ce compte ? Le livreur ne pourra plus accéder à son espace.'))return;
    if(await manageDriver({action:'set_active',driver_id:selectedDriverId,active})){
      say(active?'Compte réactivé.':'Compte désactivé.');
      await loadDrivers();
      await loadDriverDetail(selectedDriverId);
    }
  });

  // Amounts are cents. Collaborator sales include the outstanding balance.
  function estimatedTourProfit(tour,orders,cash,costs){
    let result=0;
    for(const order of orders){
      const delivered=order.status==='delivered';
      if(!delivered && (['closed','cancelled'].includes(tour.status) || !['assigned','in_delivery'].includes(order.status)))continue;
      const revenue=delivered && order.source_system!=='collaborator'?order.collected_amount:order.expected_total;
      if(revenue==null || !order.order_items?.length)return null;
      result+=Number(revenue);
      for(const item of order.order_items){
        const snapshot=Array.isArray(item.order_item_costs)?item.order_item_costs[0]:item.order_item_costs;
        const cost=snapshot?.purchase_cost_per_unit_cents??costs.get(item.product_id);
        if(cost==null || item.quantity==null)return null;
        result-=Math.round(Number(item.quantity)*Number(cost));
      }
    }
    for(const entry of cash)if(entry.entry_type==='expense')result-=Math.abs(Number(entry.amount));
    return Number.isSafeInteger(result)?result:null;
  }

  async function loadTours(){
    const body=document.getElementById('toursTable');
    const {data,error}=await db.from('tours').select('id,driver_id,status,created_at,updated_at,profiles!tours_driver_id_fkey(full_name)').order('created_at',{ascending:false}).limit(300);
    if(error){body.innerHTML='<tr><td colspan="6">Chargement des tournées impossible.</td></tr>';throw error;}
    toursCache=data||[];
    if(!toursCache.length){body.innerHTML='<tr><td colspan="6">Aucune tournée enregistrée.</td></tr>';renderMobileTourCards(body);await loadTourNotifications();refreshTourOptions();return;}
    const ids=toursCache.map(t=>t.id);
    async function tourRows(table,fields){
      const data=[];
      let count;
      do{
        const page=await db.from(table).select(fields,{count:'exact'}).in('tour_id',ids)
          .order('id').range(data.length,data.length+999);
        if(page.error)return page;
        count=page.count;
        if(!page.data.length)break;
        data.push(...page.data);
      }while(data.length<count);
      return {data,count};
    }
    const [{data:tourOrders,error:ordersError,count:orderCount},{data:cashRows,error:cashError,count:cashCount},{data:costRows}]=await Promise.all([
      tourRows('orders','id,order_number,tour_id,status,expected_total,collected_amount,updated_at,address,external_reference,source_system,order_items(product_id,product_name,unit,quantity,order_item_costs(purchase_cost_per_unit_cents))'),
      tourRows('cash_entries','tour_id,entry_type,amount,created_at'),
      db.rpc('admin_list_product_costs')
    ]);
    if(ordersError||cashError){body.innerHTML='<tr><td colspan="6">Le suivi détaillé des tournées est indisponible.</td></tr>';throw ordersError||cashError;}
    const ordersByTour=new Map(ids.map(id=>[id,(tourOrders||[]).filter(o=>o.tour_id===id)]));
    tourOrdersCache=ordersByTour;
    const cashByTour=new Map(ids.map(id=>[id,(cashRows||[]).filter(e=>e.tour_id===id)]));
    const costs=new Map((costRows||[]).map(row=>[row.product_id,row.purchase_cost_per_unit_cents]));
    const truncated=orderCount>tourOrders.length || cashCount>cashRows.length;
    const expandedTourIds=new Set();
    body.innerHTML=toursCache.map(t=>{
      const orders=ordersByTour.get(t.id)||[],cash=cashByTour.get(t.id)||[];
      const detailsExpanded=expandedTourIds.has(t.id);
      const profit=truncated?null:estimatedTourProfit(t,orders,cash,costs);
      const profitLabel=truncated?'Données partielles':profit==null?'À compléter':euros(profit);
      const count=status=>orders.filter(o=>o.status===status).length;
      const delivered=count('delivered'),notDelivered=count('not_delivered'),cancelled=count('cancelled'),inDelivery=count('in_delivery'),assigned=count('assigned');
      const treated=delivered+notDelivered+cancelled,total=orders.length,progress=total?Math.round(treated*100/total):0,success=total?Math.round(delivered*100/total):0;
      const planned=orders.reduce((sum,o)=>sum+tourCashAmount(o),0);
      const collected=cash.filter(e=>e.entry_type==='collection').reduce((sum,e)=>sum+Number(e.amount||0),0);
      const latest=[t.updated_at,...orders.map(o=>o.updated_at),...cash.map(e=>e.created_at)].filter(Boolean).sort().at(-1)||t.created_at;
      const state=t.status==='closed'?'Clôturée':t.status==='cancelled'?'Annulée':t.status==='submitted'?'Clôture soumise · à contrôler':treated===total&&total>0?'Terminée · à clôturer':t.status==='in_progress'?'En cours':'Prévue';
      const ready=total>0&&treated===total&&assigned===0&&inDelivery===0&&['planned','in_progress'].includes(t.status);
      const canCancel=['planned','in_progress'].includes(t.status)&&assigned===0&&inDelivery===0;
      let actions='';
      if(ready)actions=`<button class="primary-btn close-tour-action" type="button" data-close-tour="${escape(t.id)}" data-driver-id="${escape(t.driver_id)}" data-driver="${escape(t.profiles?.full_name||'Livreur')}" data-cash="${collected}">Clôturer la tournée</button>`;
      else if(t.status==='submitted')actions='<button class="text-btn" type="button" data-open-closures>Contrôler la clôture</button>';
      else if(t.status==='planned')actions=`<button class="secondary-btn" type="button" data-set-tour-status="in_progress" data-tour-id="${escape(t.id)}">Passer en cours</button>${canCancel?`<button class="text-btn admin-cancel" type="button" data-set-tour-status="cancelled" data-tour-id="${escape(t.id)}">Annuler la tournée</button>`:''}${assigned||inDelivery?`<div class="tour-close-blocked"><strong>Clôture en attente</strong><small>${assigned?`${assigned} commande${assigned>1?'s':''} à livrer`:''}${assigned&&inDelivery?' · ':''}${inDelivery?`${inDelivery} en livraison`:''}</small></div>`:''}`;
      else if(t.status==='in_progress'&&canCancel)actions=`<button class="text-btn admin-cancel" type="button" data-set-tour-status="cancelled" data-tour-id="${escape(t.id)}">Annuler la tournée</button>`;
      else if(assigned||inDelivery)actions=`<div class="tour-close-blocked"><strong>Clôture en attente</strong><small>${assigned?`${assigned} commande${assigned>1?'s':''} à livrer`:''}${assigned&&inDelivery?' · ':''}${inDelivery?`${inDelivery} en livraison`:''}</small><small>Termine ces commandes pour activer la clôture.</small></div>`;
      else actions='<span class="admin-note">Aucune action requise</span>';
      if(total===0&&cash.length===0&&['planned','cancelled'].includes(t.status))actions+=`<button class="text-btn admin-cancel tour-delete-action" type="button" data-delete-tour="${escape(t.id)}" data-driver="${escape(t.profiles?.full_name||'Livreur')}">Supprimer la tournée</button>`;
      const orderCards=orders.length?orders.map(order=>{
        const items=order.order_items||[];
        const source=order.source_system==='collaborator'?'COLLABORATEUR':order.source_system==='cali29'?'CALI29':'TOURNEO';
        const products=items.length?`<ul>${items.map(item=>{const unit=displayOrderUnit(item.unit);return `<li><span>${escape(displayOrderName(item.product_name))}</span><strong>${escape(item.quantity)}${unit?` ${escape(unit)}`:''}</strong></li>`;}).join('')}</ul>`:'<p class="tour-order-no-products">Aucun détail produit enregistré.</p>';
        const removeOrder=order.status==='assigned'?`<button class="text-btn admin-cancel tour-remove-order" type="button" data-remove-tour-order="${escape(order.id)}" data-order-number="${escape(order.order_number)}">Retirer de la tournée</button>`:'';
        const editStatus=order.source_system==='collaborator' && !Number(order.collected_amount) && ['planned','in_progress'].includes(t.status)
          ? ['status',...(['assigned','in_delivery','delivered'].includes(order.status)?['payment']:[])].map(mode=>`<button type="button" class="secondary-btn tour-edit-order-status" data-admin-order-status="${escape(order.id)}" data-order-number="${escape(order.order_number)}" data-current-status="${escape(order.status)}" data-collab-mode="${mode}" data-collab-tour="${escape(t.id)}" data-driver-id="${escape(t.driver_id)}" data-driver="${escape(t.profiles?.full_name||'Livreur')}">${mode==='status'?'Modifier le statut':order.status==='delivered'?'Déclarer un encaissement':'Livrer avec encaissement'}</button>`).join('')
          : order.source_system!=='collaborator'&&['planned','in_progress'].includes(t.status)&&['assigned','in_delivery','delivered','not_delivered','cancelled'].includes(order.status)?`<button class="secondary-btn tour-edit-order-status" type="button" data-admin-order-status="${escape(order.id)}" data-order-number="${escape(order.order_number)}" data-current-status="${escape(order.status)}" data-collected="${order.status==='delivered'?escape(order.collected_amount||0):''}" data-expected="${escape(order.expected_total||0)}">Modifier le statut</button>`:'';
        return `<article data-recap-row class="tour-order-card" data-hold-order="${escape(order.id)}"><header><div><small class="tour-order-source">${source}${source==='CALI29'&&order.external_reference?` · ${escape(order.external_reference)}`:''}</small>${recapLink(order.id,"Commande #"+order.order_number)}</div><span class="order-status status-${escape(order.status)}">${escape(statusLabel(order.status))}</span></header><div class="tour-order-total">${tourCashLabel(order)}</div><p class="tour-order-address"><span>Adresse</span><strong>${escape(order.address||'Adresse non renseignée')}</strong></p><div class="tour-order-items"><strong>Articles</strong>${products}</div><small class="tour-order-updated">Mis à jour ${date(order.updated_at)}</small>${editButton(order)}${removeOrder}${editStatus}</article>`;
      }).join(''):'<p class="admin-note">Aucune commande n’est actuellement affectée à cette tournée.</p>';
      return `<tr class="tour-summary-row" data-tour-row="${escape(t.id)}"><td><button class="tour-inspect-toggle" type="button" data-tour-expand="${escape(t.id)}" aria-haspopup="dialog" aria-label="${detailsExpanded?'Masquer':'Afficher'} les ${total} commande${total===1?'':'s'} de la tournée de ${escape(t.profiles?.full_name||'Livreur')}"><span class="tour-driver-name">${escape(t.profiles?.full_name||'Livreur')}</span><span class="tour-driver-date">Tournée du ${date(t.created_at)}</span><span class="tour-order-count">${total} commande${total===1?'':'s'}</span></button></td><td><span class="order-status ${ready?'status-delivered':t.status==='cancelled'?'status-cancelled':''}">${state}</span><div class="tour-progress-track" role="progressbar" aria-label="Commandes traitées" aria-valuenow="${progress}" aria-valuemin="0" aria-valuemax="100"><span style="width:${progress}%"></span></div><small>${progress}% traitées · ${success}% livrées</small></td><td><strong>${total} au total</strong><small>À livrer ${assigned} · En livraison ${inDelivery}</small><small>Livrées ${delivered} · Non livrées ${notDelivered} · Annulées ${cancelled}</small></td><td><strong>${euros(planned)}</strong><small>Encaissé : ${euros(collected)}</small><small>Reste prévu : ${euros(Math.max(0,planned-collected))}</small><small>Bénéfice estimé</small><strong class="tour-profit">${profitLabel}</strong></td><td>${date(latest)}</td><td><div class="tour-row-actions">${actions}</div></td></tr><tr class="tour-orders-detail-row" data-tour-orders="${escape(t.id)}"${detailsExpanded?'':' hidden'}><td colspan="6"><div class="tour-orders-detail-panel"><h4>Commandes de la tournée · ${escape(t.profiles?.full_name||'Livreur')}</h4><div class="tour-orders-list">${orderCards}</div></div></td></tr>`;
    }).join('');
    renderMobileTourCards(body);
    await loadTourNotifications();
    refreshTourOptions();
  }

  function renderMobileTourCards(body){
    const host=document.getElementById('toursMobileCards');
    const rows=[...body.querySelectorAll('[data-tour-row]')];
    host.innerHTML=rows.length?rows.map(row=>{
      const name=row.querySelector('.tour-driver-name')?.textContent||'Livreur';
      const day=row.querySelector('.tour-driver-date')?.textContent||'';
      const state=row.cells[1].querySelector('.order-status')?.outerHTML||'';
      const count=row.querySelector('.tour-order-count')?.textContent||'';
      return `<button type="button" class="mobile-record-card" data-tour-expand="${escape(row.dataset.tourRow)}" aria-haspopup="dialog"><span class="mobile-record-head"><strong>${escape(name)}</strong>${state}</span><span class="mobile-record-meta">${escape(day)}</span><span class="mobile-record-metrics"><span><small>Commandes</small><strong>${escape(count)}</strong></span><span><small>Prévu / encaissé</small>${row.cells[3].innerHTML}</span></span><span class="mobile-record-progress">${row.cells[1].querySelector('.tour-progress-track')?.outerHTML||''}${row.cells[1].querySelector('small')?.outerHTML||''}</span></button>`;
    }).join(''):'<p class="admin-note">Aucune tournée enregistrée.</p>';
  }

  async function loadTourNotifications(){
    const noticeHost=document.getElementById('tourNotifications');
    const {data:notices,error}=await db.from('admin_notifications').select('id,event_type,title,body,created_at')
      .neq('event_type','tour_ready').is('read_at',null).order('created_at',{ascending:false}).limit(8);
    if(error){noticeHost.innerHTML='<p class="admin-note">Notifications opérationnelles indisponibles.</p>';return;}
    noticeHost.innerHTML=notices?.length?`<h3>Alertes à traiter</h3>${notices.map(n=>`<article class="tour-notice"><div><strong>${escape(n.title)}</strong><small>${date(n.created_at)}</small><p>${escape(n.body)}</p></div><button class="text-btn" type="button" data-notice-read="${escape(n.id)}">Marquer comme lu</button></article>`).join('')}`:'<p class="admin-note">Aucune alerte en attente.</p>';
  }

  const closeTourDialog=document.getElementById('adminCloseTourDialog'),closeTourForm=document.getElementById('adminCloseTourForm');
  let pendingCloseTourId=null;
  closeTourDialog.querySelectorAll('[data-dismiss-admin-close],.driver-dialog-close').forEach(button=>button.addEventListener('click',()=>closeTourDialog.close()));
  const orderTrackingDialog=document.getElementById('orderTrackingDialog');
  orderTrackingDialog.querySelector('[data-close-order-tracking]').onclick=()=>orderTrackingDialog.close();
  orderTrackingDialog.addEventListener('click',event=>{if(event.target===orderTrackingDialog)orderTrackingDialog.close();});
  function recapLink(id,label,cali=false){
    if(!id)return escape(label);
    return `<button type="button" class="order-recap-link" ${cali?'data-recap-cali':'data-recap-id'}="${escape(id)}" aria-haspopup="dialog">${escape(label)}</button>`;
  }
  document.addEventListener('click',event=>{
    const target=event.target;
    let button=target.closest('[data-recap-id],[data-recap-cali]');
    if(!button){
      if(target.closest('button,a,input,select,textarea,details,summary,label,[role="button"]')||window.getSelection()?.toString())return;
      button=target.closest('[data-recap-row]')?.querySelector('[data-recap-id],[data-recap-cali]');
    }
    if(!button)return;
    const dialog=button.dataset.recapCali?caliOrderDialog:orderTrackingDialog;
    if(dialog.open)return;
    button.focus({preventScroll:true});
    if(button.dataset.recapCali)openCaliOrderDetail(button.dataset.recapCali);
    else openOrderTracking(button.dataset.recapId);
  });
  let recapRevision=0;
  async function openOrderTracking(id){
    const revision=++recapRevision;
    let order=ordersCache.find(o=>o.id===id);
    if(!order){
      document.getElementById('orderTrackingTitle').textContent='Commande';
      const host=document.getElementById('orderTrackingContent');
      host.textContent='Chargement du récapitulatif…';
      if(!orderTrackingDialog.open)orderTrackingDialog.showModal();
      try{
        const {data,error}=await db.from('orders').select('id,order_number,status,address,source_system,external_reference,created_at,expected_total,collected_amount,order_items(product_name,unit,quantity)').eq('id',id).maybeSingle();
        if(!orderTrackingDialog.open||revision!==recapRevision)return;
        if(error||!data)throw error;
        order=data;
      }catch{
        if(revision===recapRevision)host.textContent='Commande indisponible. Ferme cette fiche et réessaie.';
        return;
      }
    }
    const row=[...document.querySelectorAll('#ordersTable tr')].find(r=>r.querySelector('[data-delete-order]')?.dataset.deleteOrder===id);
    document.getElementById('orderTrackingTitle').textContent=`Commande #${order.order_number}`;
    const content=document.getElementById('orderTrackingContent');
    const details=row?.cells[1]?.cloneNode(true)||document.createElement('div');
    if(!row)details.innerHTML=`<p>${escape(order.address||'Adresse non renseignée')}</p>${(order.order_items||[]).map(i=>`<p>${escape(i.quantity)} × ${escape(displayOrderName(i.product_name))} ${escape(displayOrderUnit(i.unit)||'')}</p>`).join('')}`;
    const origin=order.source_system==='collaborator'?'Collaborateur':order.source_system==='cali29'?'CALI29':'TOURNEO';
    content.innerHTML=`<div class="mobile-order-summary"><span class="order-status status-${escape(order.status)}">${escape(statusLabel(order.status))}</span><strong>${tourCashLabel(order)}</strong><small>${escape(origin+(order.external_reference?' · '+order.external_reference:''))} · ${date(order.created_at)}</small></div>`;
    if(order.source_system==='tourneo'&&['pending','assigned','not_delivered'].includes(order.status)&&!document.querySelector('dialog[open]:not(#orderTrackingDialog)')){
      const assign=document.createElement('button');
      assign.type='button';assign.className='primary-btn';assign.dataset.assignManual=order.id;
      assign.style.cssText='display:block;width:100%;margin:12px 0;min-height:48px';
      assign.textContent=order.status==='pending'?'Affecter à une tournée':'Changer de tournée';
      assign.onclick=()=>{
        assignmentDraftActive=false;
        refreshAssignmentOrderOptions();
        const select=assignmentForm.elements.order_id;
        if(!Array.from(select.options).some(option=>option.value===order.id)){
          showCorrectionAlert(assignmentForm,'Cette commande n’est plus disponible. Actualise la liste des commandes.');return;
        }
        orderTrackingDialog.close();
        document.querySelector('[data-tab-target="orders"]').click();
        document.getElementById('ordersTabAssign').click();
        assignmentForm.reset();
        select.value=order.id;
        refreshTourOptions(true);
        assignmentForm.elements.driver_id.focus({preventScroll:true});
        assignmentForm.scrollIntoView({block:'center'});
      };
      content.append(assign);
    }
    if(details){const section=document.createElement('section');section.className='mobile-order-detail';section.append(...details.childNodes);content.append(section);}
    const stacked=!!document.querySelector('dialog[open]:not(#orderTrackingDialog)');
    if(row&&!stacked){const actions=document.createElement('div');actions.className='tour-tracking-dialog-actions';actions.innerHTML=row.cells[5].innerHTML;content.append(actions);}
    if(!row||stacked)content.insertAdjacentHTML('beforeend',editButton(order));
    const holdButton=document.createElement('button');holdButton.type='button';holdButton.className='secondary-btn';holdButton.textContent='Gérer la mise en attente';
    const linked=caliOrdersCache.find(c=>c.operational_order_id===order.id||c.linked_tourneo_order_id===order.id);
    holdButton.onclick=()=>window.openOrderHold({order:order.id,reference:linked?.external_reference||(order.source_system==='cali29'?order.external_reference:'tourneo_'+order.id),label:'#'+order.order_number});
    orderTrackingDialog.scrollTop=0;content.scrollTop=0;if(row&&!stacked&&!['delivered','cancelled'].includes(order.status))content.append(holdButton);if(!orderTrackingDialog.open)orderTrackingDialog.showModal();
  }
  document.addEventListener('click',event=>{
    const b=event.target.closest('[data-hold-action]');if(!b)return;
    const o=ordersCache.find(x=>x.id===b.dataset.holdAction);if(!o)return;
    const linked=caliOrdersCache.find(c=>c.operational_order_id===o.id||c.linked_tourneo_order_id===o.id);
    window.openOrderHold({order:o.id,reference:linked?.external_reference||(o.source_system==='cali29'?o.external_reference:'tourneo_'+o.id),label:'#'+o.order_number});
  });
  window.addEventListener('order-hold-updated',()=>{void syncCaliStatus();});
  document.getElementById('ordersMobileCards').addEventListener('click',event=>{const b=event.target.closest('[data-open-order-tracking]');if(b)openOrderTracking(b.dataset.openOrderTracking);});
  document.getElementById('caliMobileCards').addEventListener('click',event=>{const b=event.target.closest('[data-open-cali-order]');if(b)openCaliOrderDetail(b.dataset.openCaliOrder);});
  orderTrackingDialog.addEventListener('click',event=>{
    if(!event.target.closest('[data-chat-order],.admin-cancel,[data-delete-order]'))return;
    const id=event.target.closest('[data-chat-order]')?.dataset.chatOrder||event.target.closest('.admin-cancel')?.dataset.id||event.target.closest('[data-delete-order]')?.dataset.deleteOrder;
    const selector=event.target.closest('[data-chat-order]')?'[data-chat-order]':event.target.closest('.admin-cancel')?'.admin-cancel':'[data-delete-order]';
    const original=[...document.querySelectorAll('#ordersTable '+selector)].find(b=>(b.dataset.chatOrder||b.dataset.id||b.dataset.deleteOrder)===id);
    orderTrackingDialog.close();original?.click();
  });
  const tourTrackingDialog=document.getElementById('tourTrackingDialog');
  document.getElementById('toursMobileCards').addEventListener('click',handleTourTrackingAction);
  tourTrackingDialog.querySelector('[data-close-tour-tracking]').onclick=()=>tourTrackingDialog.close();
  tourTrackingDialog.addEventListener('click',event=>{if(event.target===tourTrackingDialog)tourTrackingDialog.close();});
  async function handleTourTrackingAction(event){
    const deleteTourButton=event.target.closest('[data-delete-tour]');
    if(deleteTourButton){
      openAdminWorkflow({type:'delete_tour',id:deleteTourButton.dataset.deleteTour,title:'Supprimer cette tournée vide ?',description:`La tournée de ${deleteTourButton.dataset.driver} sera supprimée. Cette action est réservée aux tournées sans commande ni mouvement financier et ne peut pas être annulée.`,noteHidden:true,confirmLabel:'Supprimer la tournée'});
      return;
    }
    const removeOrderButton=event.target.closest('[data-remove-tour-order]');
    if(removeOrderButton){
      openAdminWorkflow({type:'remove_tour_order',id:removeOrderButton.dataset.removeTourOrder,title:`Retirer la commande #${removeOrderButton.dataset.orderNumber} de la tournée`,description:'La commande restera dans l’historique et reviendra dans la file à affecter. La réservation du stock livreur sera libérée. Une livraison déjà commencée ne peut pas être retirée.',noteHidden:true});
      return;
    }
    const row=event.target.closest('[data-tour-row]');
    const inspectButton=event.target.closest('[data-tour-expand]');
    if(inspectButton||(row&&!event.target.closest('button,a,input,select,textarea'))){
      const id=inspectButton?.dataset.tourExpand||row?.dataset.tourRow;
      const summary=document.querySelector('[data-tour-row="'+CSS.escape(id)+'"]');
      const detail=document.querySelector('[data-tour-orders="'+CSS.escape(id)+'"]');
      if(!summary||!detail)return;
      const name=summary.querySelector('.tour-driver-name')?.textContent||'Livreur';
      document.getElementById('tourTrackingTitle').textContent=name+' · tournée';
      const host=document.getElementById('tourTrackingContent');
      const metrics=document.createElement('div');metrics.className='tour-tracking-dialog-metrics';
      for(const cell of [...summary.cells].slice(1,5)){
        const item=document.createElement('div');item.innerHTML=cell.innerHTML;metrics.append(item);
      }
      const actions=document.createElement('div');actions.className='tour-tracking-dialog-actions';
      const originalActions=summary.querySelector('.tour-row-actions');
      if(originalActions)actions.innerHTML=originalActions.innerHTML;
      const note=document.createElement('p');
      note.className='admin-note';
      note.textContent='Bénéfice estimé sur les ventes livrées et prévues, crédits collaborateurs inclus, après achats et dépenses de la tournée. Hors salaires et primes.';
      host.replaceChildren(metrics,note);
      if(actions.children.length)host.append(actions);
      const orders=detail.querySelector('.tour-orders-detail-panel');
      if(orders)host.append(orders.cloneNode(true));
      if(!tourTrackingDialog.open)tourTrackingDialog.showModal();
      return;
    }
    const orderStatusButton=event.target.closest('[data-admin-order-status]');
    if(orderStatusButton?.dataset.collabTour){
      const b=orderStatusButton.dataset;
      if(b.collabMode==='status'){
        openAdminWorkflow({type:'collab_status',id:b.adminOrderStatus,driver:b.driverId,tour:b.collabTour,
          previous:b.currentStatus,title:'Modifier le statut de la commande #'+b.orderNumber,
          description:'Aucun changement en caisse. Tu pourras déclarer un encaissement séparément.',
          noteHidden:true,confirmLabel:'Enregistrer le statut'});
        return;
      }
      openAdminWorkflow({type:'manual_collab',id:b.adminOrderStatus,driver:b.driverId,tour:b.collabTour,
        title:(b.currentStatus==='delivered'?'Encaisser la commande #':'Marquer livrée la commande #')+b.orderNumber,
        description:'Seule la somme reçue du collaborateur sera ajoutée à la caisse de '+b.driver+'. Le prix de la commande est exclu.',
        noteRequired:true,confirmLabel:'Valider la livraison et encaisser'});
      return;
    }
    if(orderStatusButton){
      openAdminWorkflow({type:'admin_order_status',id:orderStatusButton.dataset.adminOrderStatus,
        collected:orderStatusButton.dataset.collected,expected:orderStatusButton.dataset.expected,
        title:`Modifier le statut de la commande #${orderStatusButton.dataset.orderNumber}`,
        description:'Cette action peut valider une livraison à la place du livreur ou corriger son statut. Le motif sera conservé dans l’historique ; les stocks et la caisse seront ajustés, puis CALI29 sera synchronisé.',
        noteHidden:false,noteRequired:true});
      return;
    }
    const statusButton=event.target.closest('[data-set-tour-status]');
    if(statusButton){
      const requestedStatus=statusButton.dataset.setTourStatus;
      if(requestedStatus==='cancelled'){
        openAdminWorkflow({type:'set_tour_status',id:statusButton.dataset.tourId,status:requestedStatus,title:'Annuler la tournée',description:'Cette action est autorisée seulement si aucune commande n’est en attente ou en livraison. Les commandes déjà terminées restent dans l’historique.',noteHidden:true});
        return;
      }
      statusButton.disabled=true;
      db.rpc('admin_set_tour_status',{p_tour_id:statusButton.dataset.tourId,p_status:requestedStatus}).then(async({error})=>{
        statusButton.disabled=false;
        if(error){console.error('Changement état tournée refusé:',error);return say(error.message?.includes('tour_has_active_orders')?'Cette tournée contient encore une commande à traiter : réaffecte-la avant de l’annuler.':'Changement de statut impossible. Applique la migration de gestion des tournées.',true);}
        say(requestedStatus==='in_progress'?'Tournée passée en cours.':'Tournée annulée.');await loadTours();
      });
      return;
    }
    if(event.target.closest('[data-open-closures]')){document.querySelector('[data-tab-target="closures"]')?.click();return;}
    const button=event.target.closest('[data-close-tour]');if(!button)return;
    button.disabled=true;
    let cashSnapshot,cashSnapshotError;
    try{
      ({data:cashSnapshot,error:cashSnapshotError}=await db.rpc('admin_get_driver_cash_snapshot',{p_driver_id:button.dataset.driverId}));
    }catch(error){cashSnapshotError=error;}
    button.disabled=false;
    if(cashSnapshotError||!cashSnapshot){
      console.error('Lecture de la caisse avant clôture impossible:',cashSnapshotError);
      return say('Impossible de lire le solde de caisse du livreur. Actualise les tournées puis réessaie.',true);
    }
    pendingCloseTourId=button.dataset.closeTour;
    const availableCashCents=Math.max(0,Number(cashSnapshot.balance_cents)||0);
    const soldItems=new Map();
    for(const order of (tourOrdersCache.get(pendingCloseTourId)||[]).filter(item=>item.status==='delivered')){
      for(const item of order.order_items||[]){
        const name=String(item.product_name||'Produit').trim()||'Produit';
        const unit=displayOrderUnit(item.unit);
        const key=`${name.toLocaleLowerCase('fr-FR')}|${String(unit).toLocaleLowerCase('fr-FR')}`;
        const current=soldItems.get(key)||{name,unit,quantity:0};
        current.quantity+=Number(item.quantity)||0;
        soldItems.set(key,current);
      }
    }
    const soldItemsMarkup=soldItems.size
      ? `<ul class="tour-close-product-list">${[...soldItems.values()].map(item=>`<li><span>${escape(item.name)}</span><strong>${escape(item.quantity.toLocaleString('fr-FR',{maximumFractionDigits:3}))}${item.unit?` ${escape(item.unit)}`:''}</strong></li>`).join('')}</ul>`
      : '<p class="tour-close-products-empty">Aucun produit vendu enregistré sur cette tournée.</p>';
    document.getElementById('adminCloseTourSummary').innerHTML=`<strong class="tour-close-driver">${escape(button.dataset.driver)} · récapitulatif de tournée</strong><div class="tour-close-metric tour-close-total"><span>Total encaissé pendant la tournée</span><strong>${euros(button.dataset.cash)}</strong></div><section class="tour-close-products"><h3>Produits vendus · commandes livrées</h3>${soldItemsMarkup}</section>`;
    closeTourForm.elements.received_amount.value='';
    const currentCashNode=document.getElementById('adminCloseTourCurrentBalance');
    currentCashNode.innerHTML=`<span>Solde courant du sac après paiements/remises</span><strong>${euros(availableCashCents)}</strong><small>Ce solde peut être à zéro si toute la caisse a déjà été versée au livreur comme rémunération.</small>`;
    closeTourDialog.showModal();
    }
  document.getElementById('toursTable').addEventListener('click',handleTourTrackingAction);
  tourTrackingDialog.addEventListener('click',event=>{
    if(event.target.closest('[data-delete-tour],[data-remove-tour-order],[data-admin-order-status],[data-set-tour-status],[data-open-closures],[data-close-tour]')){
      tourTrackingDialog.close();void handleTourTrackingAction(event);
    }
  });
  document.getElementById('refreshTours')?.addEventListener('click',async()=>{await Promise.all([loadOrders(),loadCaliOrders(),loadTours()]);});
  document.getElementById('tourNotifications').addEventListener('click',async event=>{
    const button=event.target.closest('[data-notice-read]');if(!button)return;
    const {error}=await db.from('admin_notifications').update({read_at:new Date().toISOString()}).eq('id',button.dataset.noticeRead);
    if(error)return say('Impossible d’actualiser cette alerte.',true);
    await loadTours();
  });
  closeTourForm.addEventListener('submit',async event=>{
    event.preventDefault();if(!pendingCloseTourId)return;
    const data=new FormData(closeTourForm),amount=Number(String(data.get('received_amount')).replace(',','.'));
    if(!Number.isFinite(amount)||amount<0)return say('Saisis le montant réellement reçu.',true);
    const button=closeTourForm.querySelector('[type="submit"]');button.disabled=true;
    const {error}=await db.rpc('admin_close_tour',{p_tour_id:pendingCloseTourId,p_received_amount:amount,p_note:String(data.get('note')||''),p_action_id:crypto.randomUUID()});
    button.disabled=false;
    if(error){console.error('Clôture admin refusée:',error);return say(error.message?.includes('unfinished_tour_orders')?'Une commande est encore à traiter. Termine-la ou réaffecte-la avant de clôturer.':error.message?.includes('insufficient_driver_cash')?'Le montant reçu dépasse l’argent disponible dans le sac du livreur.':'Clôture impossible. Vérifie la caisse et la migration de gestion.',true);}
    closeTourDialog.close();pendingCloseTourId=null;say('Tournée clôturée et remise de caisse enregistrée.');await Promise.all([loadTours(),loadClosures(),...(selectedDriverId?[loadDriverDetail(selectedDriverId)]:[])]);
  });

  function refreshTourOptions(force=false){
    if(!force&&(assignmentDraftActive||assignmentForm?.contains(document.activeElement)))return;
    const select=document.getElementById('assignTour'),driverId=document.getElementById('assignDriver')?.value,previous=select?.value,isCali29=document.getElementById('assignOrder')?.value?.startsWith('cali29:');
    if(!select)return;
    const availableStatuses=isCali29?['planned','in_progress','submitted']:['planned','in_progress'];
    const list=toursCache.filter(t=>availableStatuses.includes(t.status)&&driverId&&t.driver_id===driverId);
    select.innerHTML=`<option value="" disabled selected>${driverId?(list.length?'Choisir une tournée':'Aucune tournée ouverte pour ce livreur'):'Choisir d’abord un livreur'}</option>${list.map(t=>`<option value="${escape(t.id)}">${t.status==='in_progress'?'En cours':t.status==='submitted'?'Clôture soumise · réouverte à l’affectation':'Prévue'} · créée le ${date(t.created_at)}</option>`).join('')}`;
    if(list.some(t=>t.id===previous))select.value=previous;
  }

  function refreshOrderLinesOptions(){
    const lines=document.querySelectorAll('.order-line');
    const options=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}" data-name="${escape(p.name)}" data-unit="${escape(p.unit)}" data-price="${escape(Number(p.default_price)/100)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('');
    lines.forEach(line=>{
      const select=line.querySelector('[name="product_id"]');
      const previous=select.value;
      select.innerHTML=options||'<option value="">Ajoute d’abord un produit au catalogue</option>';
      if(previous)select.value=previous;
    });
  }

  function addOrderLine(){
    const row=document.createElement('div');
    row.className='order-line';
    const options=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}" data-unit="${escape(p.unit)}" data-price="${escape(Number(p.default_price)/100)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('');
    row.innerHTML=`<label>Produit<select name="product_id" required>${options||'<option value="">Ajoute un produit</option>'}</select></label><label>Quantité<input name="quantity" type="number" min="0.001" step="0.001" value="1" required></label><label>Prix unitaire (€)<input name="unit_price" type="number" min="0" step="0.01" value="0" required></label><button class="remove-line" type="button" aria-label="Retirer cet article">×</button>`;
    document.getElementById('orderLines').appendChild(row);
    const select=row.querySelector('select');
    if(select.selectedOptions[0])row.querySelector('[name="unit_price"]').value=select.selectedOptions[0].dataset.price||'0';
  }

  function renderStockChart(){
    const select=document.getElementById('stockChartProduct');
    const selected=select.value||productCatalog.find(p=>p.active)?.id||'';
    const product=productCatalog.find(p=>p.id===selected);
    const rows=stockRows.filter(r=>r.product_id===selected);
    const grouped=new Map();

    rows.forEach(r=>{
      const label=r.location==='central'?'Réserve générale':(r.profiles?.full_name||'Livreur');
      const available=Math.max(0,Number(r.quantity_on_hand||0)-Number(r.quantity_reserved||0));
      grouped.set(label,(grouped.get(label)||0)+available);
    });

    const labels=[...grouped.keys()];
    const values=[...grouped.values()];
    const empty=document.getElementById('stockChartEmpty');
    empty.hidden=values.some(v=>v>0);

    document.getElementById('stockChartLegend').innerHTML=labels.map((label,i)=>`<div class="stock-legend-item"><span class="stock-legend-dot" style="--legend-index:${i}"></span><span>${escape(label)}</span><strong>${values[i].toLocaleString('fr-FR')} ${escape(product?.unit||'')}</strong></div>`).join('')||'<span class="stock-legend-muted">Aucun emplacement pour ce produit.</span>';

    if(!window.Chart)return;
    const canvas=document.getElementById('stockDistributionChart');
    if(stockChart)stockChart.destroy();

    stockChart=new Chart(canvas,{
      type:'doughnut',
      data:{labels,datasets:[{data:values,backgroundColor:['#9272f5','#42c9a0','#5b9de8','#f0b35b','#e879a8','#70c6d8','#a6b0c5'],borderColor:'#151d30',borderWidth:4,hoverOffset:7}]},
      options:{responsive:true,maintainAspectRatio:false,cutout:'72%',plugins:{legend:{display:false},tooltip:{callbacks:{label:ctx=>`${ctx.label}: ${Number(ctx.raw).toLocaleString('fr-FR')} ${product?.unit||''}`}}}}
    });
  }

  async function loadCentralStock(){
    const body=document.getElementById('centralStock');
    const {data,error}=await db.from('stock_balances').select('product_id,location,driver_id,quantity_on_hand,quantity_reserved,products(name,unit),profiles(full_name)').order('updated_at',{ascending:false}).limit(500);
    if(error){body.innerHTML='<tr><td colspan="3">Stocks indisponibles.</td></tr>';throw error;}
    stockRows=data||[];

    body.innerHTML=stockRows.length?stockRows.map(r=>{
      const available=Number(r.quantity_on_hand)-Number(r.quantity_reserved||0);
      return `<tr><td>${r.location==='central'?'Réserve générale':escape(r.profiles?.full_name||'Livreur')}</td><td>${escape(r.products?.name||'Produit')} <small>${escape(r.products?.unit||'')}</small></td><td><strong>${available.toLocaleString('fr-FR',{maximumFractionDigits:3})}</strong>${Number(r.quantity_reserved||0)>0?` <small>${escape(r.quantity_reserved)} réservé</small>`:''}</td></tr>`;
    }).join(''):'<tr><td colspan="3">Aucun stock enregistré. Ajoute une réception ci-dessus.</td></tr>';

    document.getElementById('stockLineCount').textContent=`${stockRows.length} ligne${stockRows.length>1?'s':''}`;
    const chartSelect=document.getElementById('stockChartProduct');
    const previous=chartSelect.value;
    chartSelect.innerHTML=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('')||'<option value="">Aucun produit actif</option>';
    if(previous&&productCatalog.some(p=>p.id===previous&&p.active))chartSelect.value=previous;
    renderStockChart();
  }

  document.getElementById('stockChartProduct').addEventListener('change',renderStockChart);

  let netProfitRequest=0;
  async function loadNetProfit(){
    const select=document.getElementById('netProfitPeriod');if(!select)return;
    const request=++netProfitRequest;
    const dateInput=document.getElementById('netProfitDate');
    const {data,error}=await db.rpc('admin_get_date_profit',{p_date:dateInput.value,p_days:Number(select.value)||1});
    if(request!==netProfitRequest)return;
    const real=document.getElementById('netProfitReal'),estimated=document.getElementById('netProfitEstimated');
    const dates=document.getElementById('netProfitDates'),detail=document.getElementById('netProfitBreakdown');
    if(error||!data||data.unavailable){dates.textContent='Calcul de la période sélectionnée';real.textContent=estimated.textContent='—';detail.textContent='Calcul indisponible.';return;}
    const fmtDate=d=>String(d).split('-').reverse().join('/');
    dates.textContent=data.start_date===data.end_date?'Journée du '+fmtDate(data.end_date):'Du '+fmtDate(data.start_date)+' au '+fmtDate(data.end_date);
    const sales=Number(data.collected_cents||0)+Number(data.collaborator_cents||0);
    const margin=sales-Number(data.cost_cents||0);
    real.textContent=Number(data.missing_costs)>0?'À compléter':euros(margin);
    estimated.textContent=data.net_cents==null?'À compléter':euros(Number(data.net_cents));
    detail.innerHTML=[['Ventes livrées · clients',data.collected_cents],
      ['Fournitures collaborateurs du jour',data.collaborator_cents],['Total des ventes',sales],
      ['Coût d’achat des marchandises',-Number(data.cost_cents||0)],['Marge avant charges',margin],
      ['Rémunérations au prorata',-Number(data.salary_cents||0)],['Autres charges et primes',-Number(data.charges_cents||0)]]
      .map(([label,value])=>'<p><span>'+label+'</span><strong>'+euros(Number(value)||0)+'</strong></p>').join('')
      +'<p>Les règlements de dettes collaborateurs sont suivis séparément et ne s’ajoutent pas aux ventes du jour.</p>'
      +(Number(data.missing_costs)>0?'<p>Prix d’achat manquant pour certaines lignes.</p>':'');
  }
  const netDate=document.getElementById('netProfitDate');
  if(netDate){netDate.value=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    netDate.addEventListener('change',()=>{if(netDate.value)void loadNetProfit();});}
  document.getElementById('netProfitPeriod')?.addEventListener('change',()=>void loadNetProfit());
  async function loadSalesChart(){
    const periodSelect=document.getElementById('salesPeriod');
    const days=Number(periodSelect?.value)||30;
    const {data:summary,error}=await db.rpc('admin_get_sales_summary',{p_days:days});

    const empty=document.getElementById('salesChartEmpty');
    const revenueNode=document.getElementById('salesRevenue');
    const costNode=document.getElementById('salesCost');
    const profitNode=document.getElementById('salesProfit');
    const countNode=document.getElementById('salesOrderCount');

    if(error||!summary){
      console.error('Chargement du résumé des encaissements impossible :',error);
      empty.textContent='Graphique indisponible : vérifie la migration de gestion.';
      empty.hidden=false;
      revenueNode.textContent='—';
      costNode.textContent='—';
      profitNode.textContent='—';
      countNode.textContent='—';
      if(salesChart){salesChart.destroy();salesChart=null;}
      return;
    }

    const dailyRows=Array.isArray(summary.days)?summary.days:[];
    const labels=dailyRows.map(day=>day.day);
    const values=dailyRows.map(day=>(Number(day.amount_cents)||0)/100);
    const total=Number(summary.total_cents)||0;
    const deliveryCount=Number(summary.deliveries_count)||0;
    const hasSales=deliveryCount>0;

    revenueNode.textContent=euros(total);
    const hasMissingCosts=Number(summary.uncosted_items_count||0)>0;
    costNode.textContent=hasMissingCosts?'À compléter':euros(summary.total_cost_cents||0);
    profitNode.textContent=hasMissingCosts?'À compléter':euros(summary.net_profit_cents||0);
    profitNode.title=hasMissingCosts?'Renseigne le prix d’achat de chaque produit vendu sur la période.':'';
    countNode.textContent=String(deliveryCount);
    empty.textContent=hasSales?'':'Aucune livraison datée sur cette période';
    empty.hidden=hasSales;

    if(!window.Chart)return;

    const canvas=document.getElementById('salesChart');
    if(salesChart){salesChart.destroy();salesChart=null;}

    canvas.style.display=hasSales?'block':'none';
    if(!hasSales)return;

    const maxValue=Math.max(...values,0);
    const niceMax=maxValue<=10?10:maxValue<=25?25:maxValue<=50?50:maxValue<=100?100:Math.ceil(maxValue/100)*100;
    const currency=new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR',maximumFractionDigits:0});
    const shortDate=value=>{
      const parts=String(value).split('-');
      return parts.length===3?`${parts[2]}/${parts[1]}`:value;
    };

    salesChart=new Chart(canvas,{
      type:'line',
      data:{
        labels,
        datasets:[{
          label:'Montant encaissé',
          data:values,
          borderColor:'#a58bff',
          backgroundColor:'rgba(146,114,245,.16)',
          borderWidth:3,
          fill:true,
          tension:.38,
          cubicInterpolationMode:'monotone',
          pointRadius:context=>context.raw>0?3:0,
          pointHoverRadius:6,
          pointHitRadius:12,
          pointBackgroundColor:'#d2c5ff',
          pointBorderColor:'#9272f5',
          pointBorderWidth:2,
          spanGaps:false
        }]
      },
      options:{
        responsive:true,
        maintainAspectRatio:false,
        interaction:{intersect:false,mode:'index'},
        layout:{padding:{top:8,right:12,bottom:0,left:4}},
        plugins:{
          legend:{display:false},
          tooltip:{
            displayColors:false,
            backgroundColor:'#111a2b',
            borderColor:'rgba(165,139,255,.4)',
            borderWidth:1,
            padding:11,
            titleColor:'#c6b8ff',
            bodyColor:'#fff',
            callbacks:{
              title:items=>shortDate(items[0]?.label||''),
              label:context=>' '+currency.format(context.parsed.y)
            }
          }
        },
        scales:{
          x:{
            grid:{display:false},
            ticks:{
              color:'#8795ad',
              maxTicksLimit:days===7?7:days===30?8:10,
              maxRotation:0,
              autoSkip:true,
              callback:function(value){return shortDate(this.getLabelForValue(value));}
            },
            border:{display:false}
          },
          y:{
            beginAtZero:true,
            min:0,
            max:niceMax,
            grid:{color:'rgba(255,255,255,.065)',drawTicks:false},
            ticks:{color:'#8795ad',count:5,padding:10,callback:value=>currency.format(value)},
            border:{display:false}
          }
        }
      }
    });
  }

  async function loadDashboardRevenue(){
    const {data,error}=await db.rpc('admin_get_sales_summary',{p_days:30});
    if(error||!data){
      console.error('Chargement du montant encaissé sur 30 jours impossible :',error);
      document.getElementById('statRevenue').textContent='—';
      return;
    }
    document.getElementById('statRevenue').textContent=euros(Number(data.total_cents)||0);
    document.getElementById('dashboardRevenuePeriod').textContent='30 derniers jours';
  }

  function renderDashboardLists(){
    const today=dashboardDetailDateKey(new Date());
    const [year,month,day]=today.split('-').map(Number);
    const start=new Date(Date.UTC(year,month-1,day-29)).toISOString().slice(0,10);
    const lists=[
      ['dashboardDeliveredList',ordersCache.filter(o=>o.status==='delivered'&&o.delivered_at&&dashboardDetailDateKey(o.delivered_at)>=start&&dashboardDetailDateKey(o.delivered_at)<=today)],
      ['dashboardPendingList',ordersCache.filter(o=>o.status==='pending')]
    ];
    const linkedIds=new Set(ordersCache.map(o=>o.id));
    const listedReferences=new Set(lists[1][1].map(o=>o.external_reference).filter(Boolean));
    for(const order of caliOrdersCache.filter(o=>o.workflow_status==='validated'&&!linkedIds.has(o.operational_order_id)&&!listedReferences.has(o.external_reference))){
      lists[1][1].push({caliId:order.id,source_system:'cali29',external_reference:order.external_reference,
        address:caliAddress(order.delivery),created_at:order.received_at,status:'pending',expected_total:Number(order.total)*100});
    }
    for(const [id,rows] of lists){
      const host=document.getElementById(id);
      if(!host)continue;
      host.innerHTML=rows.length?`<ul class="dashboard-detail-list">${rows.map(o=>{
        const source=o.source_system==='cali29'?'CALI29 · '+(o.external_reference||'#'+o.order_number):'TOURNEO · #'+o.order_number;
        const stamp=o.status==='delivered'?o.delivered_at:o.created_at;
        const amount=o.status==='delivered'?o.collected_amount:tourCashAmount(o);
        return `<li data-recap-row><div>${recapLink(o.id||o.caliId,source,!!o.caliId)}<small>${escape(o.address||'Adresse non renseignée')}</small><small>${date(stamp)} · ${escape(statusLabel(o.status))}</small></div><b>${euros(amount||0)}</b></li>`;
      }).join('')}</ul>`:'<p class="dashboard-detail-empty">Aucune commande dans cette catégorie.</p>';
    }
  }


  const dashboardDetailDialog=document.getElementById('dashboardDetailDialog');
  const dashboardDetailDateKey=value=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
  function openDashboardDetail(kind){
    const todayKey=dashboardDetailDateKey(new Date());
    const periodDays=30;
    const [year,month,day]=todayKey.split('-').map(Number);
    const startKey=new Date(Date.UTC(year,month-1,day-(periodDays-1))).toISOString().slice(0,10);
    let title='',description='',rows=[];
    if(kind==='today'){
      title='Commandes créées aujourd’hui';description='Commandes reçues ou saisies depuis le début de la journée.';
      rows=ordersCache.filter(order=>dashboardDetailDateKey(order.created_at)===todayKey);
    }else if(kind==='pending'){
      title='Commandes à attribuer';description='Commandes en attente d’affectation à une tournée.';
      rows=ordersCache.filter(order=>order.status==='pending');
    }else if(kind==='delivery'){
      title='Livraisons en cours';description='Commandes dont le livreur a démarré la livraison.';
      rows=ordersCache.filter(order=>order.status==='in_delivery');
    }else if(kind==='revenue'){
      title='Commandes livrées sur la période';description=`Livraisons du ${startKey.split('-').reverse().join('/')} au ${todayKey.split('-').reverse().join('/')}. Le total tient compte des encaissements réellement enregistrés.`;
      rows=ordersCache.filter(order=>order.status==='delivered'&&order.delivered_at&&dashboardDetailDateKey(order.delivered_at)>=startKey&&dashboardDetailDateKey(order.delivered_at)<=todayKey);
    }else{
      title='Livreurs actifs';description='Comptes livreurs actifs dans TOURNEO.';
      const content=document.getElementById('dashboardDetailContent');
      content.innerHTML=driversCache.length?`<ul class="dashboard-detail-list">${driversCache.map(driver=>`<li><strong>${escape(driver.full_name||'Livreur')}</strong><small>${escape(driver.username||'Compte actif')}</small></li>`).join('')}</ul>`:'<p class="dashboard-detail-empty">Aucun livreur actif.</p>';
      document.getElementById('dashboardDetailTitle').textContent=title;
      document.getElementById('dashboardDetailDescription').textContent=description;
      dashboardDetailDialog.showModal();return;
    }
    const content=document.getElementById('dashboardDetailContent');
    content.innerHTML=rows.length?`<ul class="dashboard-detail-list">${rows.map(order=>{
      const source=order.source_system==='cali29'?`CALI29 · ${order.external_reference||`#${order.order_number}`}`:`TOURNEO · #${order.order_number}`;
      const amount=order.status==='delivered'?euros(order.collected_amount||0):tourCashLabel(order);
      const stamp=kind==='revenue'?order.delivered_at:order.created_at;
      return `<li data-recap-row><div>${recapLink(order.id,source)}<small>${escape(order.address||'Adresse non renseignée')}</small><small>${date(stamp)} · ${escape(statusLabel(order.status))}</small></div><b>${amount}</b></li>`;
    }).join('')}</ul>`:`<p class="dashboard-detail-empty">Aucune commande dans cette catégorie.</p>`;
    document.getElementById('dashboardDetailTitle').textContent=title;
    document.getElementById('dashboardDetailDescription').textContent=description;
    dashboardDetailDialog.showModal();
  }
  document.querySelectorAll('[data-dashboard-detail]').forEach(button=>button.addEventListener('click',()=>openDashboardDetail(button.dataset.dashboardDetail)));
  dashboardDetailDialog.querySelector('[data-close-dashboard-detail]').addEventListener('click',()=>dashboardDetailDialog.close());
  dashboardDetailDialog.addEventListener('click',event=>{if(event.target===dashboardDetailDialog)dashboardDetailDialog.close();});

  async function loadClosures(){
    const body=document.getElementById('closuresTable');
    const {data,error}=await db.from('tour_closures')
      .select('id,expected_cash,actual_cash,received_cash,variance,driver_note,submitted_at,profiles!tour_closures_driver_id_fkey(full_name)')
      .eq('status','submitted')
      .order('submitted_at',{ascending:false})
      .limit(100);

    if(error){
      body.innerHTML='<tr><td colspan="6">Clôtures indisponibles.</td></tr>';
      throw error;
    }

    body.innerHTML=data?.length?data.map(c=>`<tr>
      <td>${escape(c.profiles?.full_name||'Livreur')}</td>
      <td>${euros(c.expected_cash)}</td>
      <td>${euros(c.actual_cash)}</td>
      <td>${euros(c.variance)}</td>
      <td>${escape(c.driver_note||'—')}</td>
      <td>
        <button class="text-btn" type="button" data-review="${escape(c.id)}" data-actual-cash="${Number(c.actual_cash)}" data-approved="true">Valider et saisir la remise</button>
        <button class="text-btn admin-cancel" type="button" data-review="${escape(c.id)}" data-approved="false">Renvoyer</button>
      </td>
    </tr>`).join(''):'<tr><td colspan="6">Aucune clôture en attente.</td></tr>';
  }

  let refreshInFlight=null;
  function refresh(){
    if(refreshInFlight)return refreshInFlight;
    refreshInFlight=refreshCore().finally(()=>{refreshInFlight=null;});
    return refreshInFlight;
  }
  async function refreshCore(){
    const refreshButton=document.getElementById('refreshAdmin');
    refreshButton.disabled=true;
    try{
      await loadCaliChats();
      if(!caliStockReconcileAttempted){
        caliStockReconcileAttempted=true;
        const {data,error}=await db.rpc('admin_reconcile_cali29_delivered_stock');
        if(error)console.warn('Rattrapage du stock des livraisons CALI29 indisponible :',error);
        else if(Number(data?.processed)>0||Number(data?.pending)>0)console.info('Rattrapage stock CALI29 :',data);
        const {data:releaseData,error:releaseError}=await db.rpc('admin_release_terminal_cali29_reservations');
        if(releaseError)console.warn('Libération des réservations CALI29 terminées indisponible :',releaseError);
        else if(Number(releaseData?.released_quantity)>0)console.info('Réservations CALI29 terminées libérées :',releaseData);
      }
      await Promise.all([
        loadOrders(),
        loadProducts(),
        loadDrivers(),
        loadTours(),
        loadCentralStock(),
        loadClosures(),
        loadSalesChart(),
        loadDashboardRevenue(),
        loadNetProfit()
      ]);
      await loadCaliOrders();
      await syncCaliStatus();
    }catch(error){
      console.error('Actualisation du tableau de bord impossible :',error);
      say('Certaines données n’ont pas pu être chargées. Recharge ou vérifie la configuration Supabase.',true);
    }finally{
      refreshButton.disabled=false;
    }
  }

  document.getElementById('refreshAdmin').addEventListener('click',refresh);
  document.getElementById('salesPeriod').addEventListener('change',loadSalesChart);

  document.getElementById('productForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const form=event.currentTarget;
    const values=Object.fromEntries(new FormData(form));
    const initialStock=Number(values.initial_stock||0);
    const purchaseCost=String(values.purchase_cost||'').trim()===''?null:Math.round(Number(values.purchase_cost)*100);
    const productName=String(values.name||'').trim();
    const productUnit=String(values.unit||'').trim();

    if(!productName||!productUnit)return say('Le nom et l’unité du produit sont obligatoires.',true);
    if(!Number.isFinite(initialStock)||initialStock<0){
      return say('Le stock initial doit être un nombre positif ou égal à zéro.',true);
    }
    if(purchaseCost!==null&&(!Number.isSafeInteger(purchaseCost)||purchaseCost<0)){
      return say('Le prix d’achat doit être un montant valide supérieur ou égal à zéro.',true);
    }

    const {data:productId,error}=await db.rpc('create_product_with_initial_stock_v2',{
      p_name:productName,
      p_unit:productUnit,
      p_initial_stock:initialStock,
      p_purchase_cost_per_unit_cents:purchaseCost
    });

    if(error){
      if(error.code==='23505'||error.message?.includes('product_already_exists')){
        try{await loadProducts();}catch(loadError){console.error(loadError);}
        const normalize=value=>String(value||'').trim().toLocaleLowerCase('fr-FR');
        const existing=productCatalog.find(product=>normalize(product.name)===normalize(productName)&&normalize(product.unit)===normalize(productUnit));
        if(existing?.active){
          prepareCentralReceipt(existing.id,initialStock);
          form.reset();
          return say(initialStock>0
            ?`Cette référence existe déjà : ${initialStock.toLocaleString('fr-FR')} ${productUnit} sont prêts à être ajoutés. Vérifie la quantité puis valide le mouvement.`
            :'Cette référence existe déjà. Indique la quantité à ajouter à la réserve générale puis valide le mouvement.');
        }
        if(existing)return say('Cette référence existe déjà mais le produit est inactif. Réactive-le avant de lui ajouter du stock.',true);
      }
      console.error('Création atomique du produit :',error);
      return say('Produit non ajouté. Vérifie le nom, l’unité et la migration de gestion.',true);
    }

    if(!productId){
      console.error('Réponse incomplète de create_product_with_initial_stock.');
      return say('Réponse serveur incomplète : vérifie le catalogue avant de recommencer.',true);
    }

    form.reset();
    say(initialStock>0?'Produit créé et stock initial ajouté à la réserve dans une seule opération.':'Produit ajouté au catalogue.');
    await Promise.all([loadProducts(),loadCentralStock()]);
  });

  document.getElementById('addOrderLine').addEventListener('click',addOrderLine);
  assignmentForm?.addEventListener('change',()=>{assignmentDraftActive=true;});
  assignmentForm?.addEventListener('focusout',event=>{
    if(!assignmentForm.contains(event.relatedTarget)){
      assignmentDraftActive=false;
      refreshAssignmentOrderOptions();
      refreshTourOptions();
    }
  });
  document.getElementById('assignDriver').addEventListener('change',()=>refreshTourOptions(true));
  document.getElementById('assignOrder').addEventListener('change',()=>refreshTourOptions(true));

  document.getElementById('orderLines').addEventListener('change',event=>{
    const line=event.target.closest('.order-line');
    if(!line)return;
    if(event.target.matches('[name="product_id"]'))line.querySelector('[name="unit_price"]').value=event.target.selectedOptions[0]?.dataset.price||'0';
    updateOrderTotal();
  });

  document.getElementById('orderLines').addEventListener('input',updateOrderTotal);
  document.getElementById('orderLines').addEventListener('click',event=>{
    if(!event.target.matches('.remove-line'))return;
    event.target.closest('.order-line').remove();
    updateOrderTotal();
  });

  function updateOrderTotal(){
    const total=[...document.querySelectorAll('.order-line')].reduce((sum,line)=>{
      const quantity=Number(line.querySelector('[name="quantity"]').value)||0;
      const unitPriceCents=Math.round((Number(line.querySelector('[name="unit_price"]').value)||0)*100);
      return sum+Math.round(quantity*unitPriceCents);
    },0);
    document.getElementById('orderTotal').value=(total/100).toFixed(2);
  }

  document.getElementById('orderForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const form=event.currentTarget;
    const v=Object.fromEntries(new FormData(form));
    const items=[...document.querySelectorAll('.order-line')].map(line=>({
      product_id:line.querySelector('[name="product_id"]').value,
      quantity:Number(line.querySelector('[name="quantity"]').value),
      unit_price:Number(line.querySelector('[name="unit_price"]').value)
    }));

    if(!items.length)return say('Ajoute au moins un article à la commande.',true);

    const {error}=await db.rpc('create_order_with_items',{
      p_customer_name:v.customer_name.trim(),
      p_address:v.address.trim(),
      p_instructions:v.instructions.trim(),
      p_expected_total:Number(v.expected_total),
      p_items:items
    });

    if(error){
      console.error(error);
      return say('Commande non créée : vérifie que la migration des fonctions métier est installée et que les champs sont valides.',true);
    }

    form.reset();
    document.getElementById('orderLines').replaceChildren();
    document.getElementById('orderTotal').value='0';
    document.getElementById('ordersTabAll').click();
    const filter=document.querySelector('[data-status-key="manual"]');
    filter.click();
    filter.focus();
    filter.scrollIntoView({block:'center'});
    say('Commande enregistrée. Actualisation des saisies manuelles…');
    try{
      await loadOrders();
      say('Commande enregistrée dans les saisies manuelles.');
    }catch(error){
      console.error(error);
      say('Commande enregistrée. Actualise la liste sans recréer la commande.',true);
    }
    await loadClosures();
  });

  document.getElementById('tourForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const form=event.currentTarget,driverId=new FormData(form).get('driver_id');
    if(!driverId)return say('Choisis un livreur avant de créer la tournée.',true);
    const {error}=await db.rpc('create_tour',{p_driver_id:driverId});
    if(error){
      console.error('Création tournée refusée :',error);
      if(error.message?.includes('driver_has_open_tour'))return say('Ce livreur possède déjà une tournée ouverte ou en attente de validation. Termine ou fais valider cette tournée avant d’en créer une autre.',true);
      return say('Tournée non créée : vérifie le livreur, les droits et la migration de gestion.',true);
    }
    form.reset();
    say('Tournée créée.');
    await loadTours();
  });

  document.getElementById('assignForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const form=event.currentTarget,v=Object.fromEntries(new FormData(form));
    if(!v.order_id||!v.driver_id||!v.tour_id)return say('Choisis une commande, un livreur et sa tournée avant de valider.',true);
    const isCali29=v.order_id.startsWith('cali29:');
    const isCollaborator=v.order_id.startsWith('collaborator:');
    const result=isCollaborator
      ? await db.rpc('admin_dispatch_collaborator_request',{p_request:v.order_id.slice('collaborator:'.length),p_driver:v.driver_id,p_tour:v.tour_id})
      : isCali29
      ? await db.rpc('assign_cali29_order_to_tour',{p_cali29_order_id:v.order_id.slice('cali29:'.length),p_tour_id:v.tour_id})
      : await db.rpc('assign_order',{p_order_id:v.order_id,p_driver_id:v.driver_id,p_tour_id:v.tour_id});
    const {error}=result;

    if(error){
      console.error(error);
      if(isCollaborator){
        const messages={
          invalid_tour:'Choisis une tournée prévue ou en cours pour ce livreur.',
          active_driver_required:'Choisis un livreur actif.',
          request_not_approved:'La demande collaborateur doit être validée.',
          order_not_assignable:'Cette commande n’est plus en attente. Actualise les commandes.',
          collaborator_delivery_locked:'La livraison est verrouillée. Vérifie les déclarations de livraison.'
        };
        return say(messages[error.message]||'Affectation collaborateur refusée ('+(error.code||'erreur inconnue')+').',true);
      }
      if(error.message?.includes('insufficient_driver_stock'))return showCorrectionAlert(form,'Stock du livreur insuffisant');
      const msg=error.message?.includes('cali29_order_not_assignable')?'Cette commande CALI29 n’est plus disponible pour affectation. Actualise la file.':'Affectation refusée : vérifie le livreur, sa tournée et la commande.';
      return say(msg,true);
    }
    assignmentDraftActive=false;
    form.reset();
    refreshAssignmentOrderOptions();
    refreshTourOptions(true);
    if(isCollaborator){say('Commande collaborateur affectée. Aucun stock livreur débité.');await Promise.all([loadOrders(),loadTours()]);}
    else if(isCali29){say(`Commande CALI29 affectée à ${result.data?.driver_name||'la tournée'} ; stock livreur réservé.`);await syncCaliStatus();await Promise.all([loadOrders(),loadCaliOrders(),loadTours()]);}
    else{say('Commande affectée et stock réservé.');await Promise.all([loadOrders(),loadTours(),loadCentralStock()]);}
  });

  const stockOperation=document.getElementById('stockOperation');
  const stockDriverField=document.getElementById('stockDriverField');
  const stockProduct=document.getElementById('stockProduct');
  const stockQuantity=document.getElementById('stockQuantity');

  function prepareCentralReceipt(productId,quantity=''){
    document.querySelector('[data-tab-target="catalogue"]')?.click();
    document.dispatchEvent(new CustomEvent('admin:select-subview',{detail:{group:'catalogue',view:'restock'}}));
    document.getElementById('catalogueRestockProduct').value=productId;
    document.getElementById('catalogueRestockQuantity').value=quantity>0?String(quantity):'';
    document.getElementById('catalogueRestockNote').value='';
    document.getElementById('catalogueRestockQuantity').focus({preventScroll:true});
  }

  function updateStockForm(){
    const needsDriver=stockOperation.value!=='receive_central_stock';
    stockDriverField.hidden=!needsDriver;
    stockDriverField.style.display=needsDriver?'':'none';
    document.getElementById('stockDriver').required=needsDriver;
    const hint=document.getElementById('stockMovementHint');
    if(hint)hint.textContent=stockOperation.value==='restock_driver'
      ?'Après validation, la quantité sera retirée de la réserve générale et ajoutée au stock du livreur.'
      :stockOperation.value==='receive_central_stock'
        ?'Cette quantité sera ajoutée au stock de la réserve générale.'
        :'Cette quantité sera retirée du stock disponible du livreur et rendue à la réserve générale.';
  }

  stockOperation.addEventListener('change',updateStockForm);
  updateStockForm();

  document.getElementById('centralRestockForm').addEventListener('submit',event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(event.currentTarget));
    stockOperation.value='receive_central_stock';
    updateStockForm();
    stockProduct.value=values.product_id;
    stockQuantity.value=values.quantity;
    document.getElementById('stockNote').value=values.note||'';
    const movementForm=document.getElementById('stockForm');
    if(!movementForm.reportValidity())return;
    movementForm.dataset.catalogueRestock='true';
    event.currentTarget.querySelector('button[type="submit"]').disabled=true;
    movementForm.requestSubmit();
  });

  document.getElementById('productsList').addEventListener('click',async event=>{
    const supplyButton=event.target.closest('[data-save-supply-price]');
    if(supplyButton){
      const id=supplyButton.dataset.saveSupplyPrice;
      const raw=document.querySelector(`[data-supply-price-for="${CSS.escape(id)}"]`)?.value;
      const cents=Math.round(Number(raw)*100);
      if(!Number.isSafeInteger(cents)||cents<=0)return say('Saisis un tarif de fourniture positif.',true);
      supplyButton.disabled=true;
      const {error}=await db.rpc('admin_set_collaborator_product_price',{p_id:id,p_cents:cents});
      supplyButton.disabled=false;
      if(error)return say('Tarif non enregistré : '+error.message,true);
      await loadProducts();return say('Tarif de fourniture enregistré.');
    }
    const saveButton=event.target.closest('[data-save-purchase-cost]');
    if(saveButton){
      const productId=saveButton.dataset.savePurchaseCost;
      const input=document.querySelector(`[data-purchase-cost-for="${CSS.escape(productId)}"]`);
      const raw=String(input?.value??'').trim();
      const amount=raw===''?null:Math.round(Number(raw.replace(',','.'))*100);
      if(raw!==''&&(!Number.isSafeInteger(amount)||amount<0))return say('Entre un prix d’achat valide, supérieur ou égal à zéro.',true);
      saveButton.disabled=true;
      const {error}=await db.rpc('admin_set_product_purchase_cost',{p_product_id:productId,p_purchase_cost_per_unit_cents:amount});
      saveButton.disabled=false;
      if(error){console.error('Enregistrement du prix d’achat impossible :',error);return say('Prix non enregistré. Vérifie la migration et tes droits administrateur.',true);}
      await Promise.all([loadProducts(),loadSalesChart(),loadTours()]);
      return say('Prix d’achat enregistré. Le bénéfice des périodes affichées sera recalculé.');
    }
    const button=event.target.closest('[data-restock-product]');
    if(!button)return;
    prepareCentralReceipt(button.dataset.restockProduct);
    say('Produit sélectionné. Saisis la quantité à ajouter à la réserve générale, puis valide le mouvement.');
  });

  // Gestion des mouvements de stock — version corrigée.
  document.getElementById('stockForm').addEventListener('submit',async event=>{
    event.preventDefault();

    // Capturer le formulaire avant tout await :
    // event.currentTarget peut devenir null après un appel asynchrone.
    const form=event.currentTarget;
    const quantityInput=form.querySelector('[name="quantity"]');
    const noteInput=form.querySelector('[name="note"]');
    const submitButton=form.querySelector('button[type="submit"]');

    const v=Object.fromEntries(new FormData(form));
    const quantity=Number(v.quantity);

    if(!Number.isFinite(quantity)||quantity<=0){
      return say('La quantité doit être supérieure à zéro.',true);
    }

    if(v.operation==='restock_driver'){
      const product=productCatalog.find(item=>item.id===v.product_id);
      const central=stockRows.find(row=>row.location==='central'&&row.product_id===v.product_id);
      const available=Math.max(0,Number(central?.quantity_on_hand||0)-Number(central?.quantity_reserved||0));
      if(quantity>available){
        return say(`Réserve générale insuffisante : ${available.toLocaleString('fr-FR',{maximumFractionDigits:3})} ${product?.unit||''} disponibles. Aucun transfert n’a été effectué.`,true);
      }
    }

    const args={
      p_product_id:v.product_id,
      p_quantity:quantity,
      p_note:v.note||''
    };

    if(v.operation!=='receive_central_stock'){
      args.p_driver_id=v.driver_id;
    }

    if(submitButton)submitButton.disabled=true;

    try{
      const {error}=await db.rpc(v.operation,args);

      if(error){
        console.error('Erreur mouvement de stock :',error);
        if(v.operation==='restock_driver'&&/insufficient_central_stock|check constraint/i.test(error.message||'')){
          return say('Le stock disponible de la réserve générale a changé. Actualise les stocks et réessaie ; aucun transfert partiel n’a été appliqué.',true);
        }
        return say('Mouvement refusé : quantité, stock disponible ou fonction Supabase à vérifier.',true);
      }

      say(
        v.operation==='receive_central_stock'
          ?'Quantité ajoutée à la réserve générale.'
          :v.operation==='restock_driver'
            ?`Transfert enregistr\u00e9 : ${quantity.toLocaleString('fr-FR',{maximumFractionDigits:3})} ${productCatalog.find(item=>item.id===v.product_id)?.unit||''} de ${productCatalog.find(item=>item.id===v.product_id)?.name||'produit'} vers ${driversCache.find(item=>item.id===v.driver_id)?.full_name||'le livreur'}.`
            :'Stock retourné à la réserve générale.'
      );

      if(quantityInput)quantityInput.value='';
      if(noteInput)noteInput.value='';

      await Promise.all([
        loadCentralStock(),
        loadProducts()
      ]);

    }catch(error){
      console.error('Erreur inattendue pendant le mouvement de stock :',error);
      say('Erreur pendant la mise à jour du stock.',true);

    }finally{
      if(submitButton)submitButton.disabled=false;
      if(form.dataset.catalogueRestock==='true'){
        delete form.dataset.catalogueRestock;
        document.querySelector('#centralRestockForm button[type="submit"]').disabled=false;
      }
    }
  });

  const workflowDialog=document.getElementById('adminWorkflowDialog'),workflowForm=document.getElementById('adminWorkflowForm');
  let pendingAdminWorkflow=null;
  workflowDialog.querySelectorAll('[data-dismiss-admin-workflow]').forEach(button=>button.addEventListener('click',()=>workflowDialog.close()));
  const openAdminWorkflow=(details)=>{
    pendingAdminWorkflow=details;
    document.getElementById('adminWorkflowTitle').textContent=details.title;
    document.getElementById('adminWorkflowDescription').textContent=details.description;
    const amountField=document.getElementById('adminWorkflowAmountField'),amountInput=amountField.querySelector('input');
    amountField.hidden=!details.amount&&details.type!=='manual_collab';
    amountInput.required=!amountField.hidden;
    amountInput.min=details.type==='manual_collab'?'0.01':'0';
    amountInput.value=details.amount||'';
    const statusField=document.getElementById('adminWorkflowStatusField'),statusInput=statusField.querySelector('select');
    statusField.hidden=!['admin_order_status','collab_status'].includes(details.type);statusInput.required=!statusField.hidden;statusInput.value=details.previous||'';
    const amountLabel=amountField.querySelector('span');if(amountLabel)amountLabel.textContent=details.type==='admin_order_status'?'Montant réellement encaissé (€)':'Somme reçue (€)';
    const noteField=document.getElementById('adminWorkflowNoteField'),noteInput=noteField.querySelector('textarea');
    noteField.hidden=details.noteHidden||false;noteInput.required=Boolean(details.noteRequired);noteInput.value='';
    noteInput.placeholder=details.type==='admin_order_status'?'Ex. confirmation téléphonique du livreur, erreur de statut…':'Saisir une note';
    const expected=String(details.confirmReference||'');
    const digits=expected.match(/^(?:CALI-)?([0-9]+)$/i)?.[1]?.replace(/^0+(?=[0-9])/,'');
    const referenceField=document.getElementById('adminWorkflowConfirmReferenceField'),referenceInput=referenceField.querySelector('input');
    referenceField.hidden=details.type!=='hard_delete_order';referenceInput.required=details.type==='hard_delete_order';referenceInput.value='';referenceInput.placeholder=digits||expected;
    referenceInput.inputMode=digits?'numeric':'text';
    referenceField.querySelector('span').textContent=digits?'Commande '+expected+' · Saisis '+digits+' pour confirmer':'Recopie la référence '+expected;
    const warning=document.getElementById('deleteReferenceWarning');
    warning.textContent='';
    referenceInput.oninput=()=>{warning.textContent='';};
    const confirmButton=workflowForm.querySelector('[type="submit"]');if(confirmButton)confirmButton.textContent=details.confirmLabel||'Confirmer';
    workflowDialog.showModal();
  };
  document.getElementById('adminWorkflowForm').elements.order_status.addEventListener('change',event=>{
    if(pendingAdminWorkflow?.type!=='admin_order_status')return;
    const amountField=document.getElementById('adminWorkflowAmountField'),amountInput=amountField.querySelector('input');
    const delivered=event.target.value==='delivered';amountField.hidden=!delivered;amountInput.required=delivered;
    if(delivered&&!amountInput.value){const cents=pendingAdminWorkflow.collected||pendingAdminWorkflow.expected||0;amountInput.value=(Number(cents)/100).toFixed(2);}
  });
  document.getElementById('closuresTable').addEventListener('click',event=>{
    const button=event.target.closest('[data-review]');
    if(!button)return;
    const approved=button.dataset.approved==='true';
    openAdminWorkflow({type:'review_closure',id:button.dataset.review,approved,amount:approved?(Number(button.dataset.actualCash||0)/100).toFixed(2):null,
      title:approved?'Valider la clôture':'Renvoyer la clôture',description:approved?'Confirme le montant réellement reçu du livreur. Il sera déduit de sa caisse.':'Indique le motif à transmettre au livreur.',noteHidden:false,noteRequired:!approved});
  });

  document.getElementById('ordersTable').addEventListener('click',async event=>{
    const chatButton = event.target.closest('[data-chat-order]');
    if (chatButton) { document.querySelector('[data-tab-target="chats"]')?.click(); document.querySelector('[data-chat-view-target="customer"]')?.click(); await showAdminChat(chatButton.dataset.chatOrder); return; }
    const button=event.target.closest('.admin-cancel');
    const deleteButton=event.target.closest('[data-delete-order]');
    if(deleteButton){
      const order=ordersCache.find(item=>item.id===deleteButton.dataset.deleteOrder);if(!order)return;
      openAdminWorkflow({type:'hard_delete_order',id:order.id,title:'Supprimer définitivement la commande',confirmReference:String(order.order_number),
        description:`La commande #${order.order_number} sera supprimée de TOURNEO et, si elle vient de CALI29, de la file correspondante. Les écritures déjà enregistrées de stock et de caisse seront conservées dans l’historique, détachées de la commande. Cette action est irréversible. Recopie la référence et indique un motif.`,noteRequired:true,confirmLabel:'Supprimer définitivement'});return;
    }
    if(!button)return;
    openAdminWorkflow({type:'cancel_order',id:button.dataset.id,title:'Annuler la commande',
      description:'La commande restera dans l’historique. Le motif sera visible par le livreur et l’administration.',noteHidden:false,noteRequired:false});
  });

  document.getElementById('caliOrdersTable').addEventListener('click',event=>{
    const button=event.target.closest('[data-delete-cali-order]');if(!button)return;
    const order=caliOrdersCache.find(item=>item.id===button.dataset.deleteCaliOrder);if(!order)return;
    openAdminWorkflow({type:'hard_delete_order',caliId:order.id,title:'Supprimer définitivement la commande CALI29',confirmReference:order.external_reference,
      description:`La commande CALI29 ${order.external_reference} sera supprimée de la file et, si elle est liée, de TOURNEO. Les mouvements de stock et de caisse déjà enregistrés resteront dans l’historique, détachés de la commande. Cette action est irréversible. Recopie la référence et indique un motif.`,noteRequired:true,confirmLabel:'Supprimer définitivement'});
  });

  workflowForm.addEventListener('submit',async event=>{
    event.preventDefault();if(!pendingAdminWorkflow)return;
    const data=new FormData(workflowForm),note=String(data.get('note')||'').trim();
    const submit=workflowForm.querySelector('[type="submit"]');submit.disabled=true;
    let error=null;
    if(pendingAdminWorkflow.type==='delete_chat'){
      try{await caliChatRequest({action:'delete',tourneo_order_id:pendingAdminWorkflow.id});}
      catch(requestError){error=requestError;}
    }else if(pendingAdminWorkflow.type==='hard_delete_order'){
      const confirmation=String(pendingAdminWorkflow.confirmReference||'');
      const field=workflowForm.elements.confirm_reference;
      if(!matchesDeletionReference(field.value,confirmation)){
        submit.disabled=false;
        document.getElementById('deleteReferenceWarning').textContent='Numéro incorrect pour '+confirmation+'. Rien n’a été supprimé.';
        field.focus();field.select();return;
      }
      if(!note){submit.disabled=false;return say('Indique le motif de suppression.',true);}
      const result=await db.rpc('admin_delete_order',{p_order_id:pendingAdminWorkflow.id||null,p_cali29_order_id:pendingAdminWorkflow.caliId||null,p_confirm_reference:confirmation,p_reason:note});error=result.error;
    }else if(pendingAdminWorkflow.type==='cali_decision'){
      if(pendingAdminWorkflow.noteRequired&&!note){submit.disabled=false;return say('Indique le motif du refus.',true);}
      const result=await db.rpc('admin_set_cali29_order_decision',{p_order_id:pendingAdminWorkflow.id,p_decision:pendingAdminWorkflow.decision,p_reason:note});error=result.error;
    }else if(pendingAdminWorkflow.type==='archive_cali29'){
      if(!note){submit.disabled=false;return say('Indique un motif pour archiver cette commande.',true);}
      const result=await db.rpc('admin_archive_cali29_order',{p_order_id:pendingAdminWorkflow.id,p_reason:note});error=result.error;
    }else if(pendingAdminWorkflow.type==='collab_status'){
      const w=pendingAdminWorkflow;
      const result=await db.rpc('admin_collaborator_status_only',{p_order:w.id,p_driver:w.driver,p_tour:w.tour,p_previous:w.previous,p_status:data.get('order_status')});
      error=result.error;
    }else if(pendingAdminWorkflow.type==='manual_collab'){
      const w=pendingAdminWorkflow;
      const cents=Math.round(Number(data.get('received_amount'))*100);
      if(!Number.isSafeInteger(cents)||cents<=0||!note){
        submit.disabled=false;return say('Indique le montant reçu et le motif.',true);
      }
      const result=await db.rpc('admin_deliver_collaborator_order',{
        p_order:w.id,p_driver:w.driver,p_tour:w.tour,p_cents:cents,p_note:note
      });
      error=result.error;
      if(!error)w.cents=cents;
    }else if(pendingAdminWorkflow.type==='admin_order_status'){
      const status=String(data.get('order_status')||'');
      const amount=status==='delivered'?Number(String(data.get('received_amount')).replace(',','.')):null;
      if(!status){submit.disabled=false;return say('Choisis le nouveau statut.',true);}
      if(status==='delivered'&&(!Number.isFinite(amount)||amount<0)){submit.disabled=false;return say('Saisis le montant réellement encaissé.',true);}
      if(!note){submit.disabled=false;return say('Ajoute un motif pour garder une trace de cette correction.',true);}
      const result=await db.rpc('admin_set_order_status',{p_order_id:pendingAdminWorkflow.id,p_status:status,p_collected_amount:amount,p_note:note,p_action_id:crypto.randomUUID()});error=result.error;
    }else if(pendingAdminWorkflow.type==='cancel_order'){
      const result=await db.rpc('cancel_order',{p_order_id:pendingAdminWorkflow.id,p_note:note});error=result.error;
    }else if(pendingAdminWorkflow.type==='remove_tour_order'){
      const result=await db.rpc('admin_remove_order_from_tour',{p_order_id:pendingAdminWorkflow.id});error=result.error;
    }else if(pendingAdminWorkflow.type==='set_tour_status'){
      const result=await db.rpc('admin_set_tour_status',{p_tour_id:pendingAdminWorkflow.id,p_status:pendingAdminWorkflow.status});error=result.error;
    }else if(pendingAdminWorkflow.type==='delete_tour'){
      const result=await db.rpc('admin_delete_empty_tour',{p_tour_id:pendingAdminWorkflow.id});error=result.error;
    }else{
      const approved=pendingAdminWorkflow.approved;
      const amount=approved?Number(String(data.get('received_amount')).replace(',','.')):null;
      if(approved&&(!Number.isFinite(amount)||amount<0)){submit.disabled=false;return say('Saisis un montant reçu valide.',true);}
      const result=await db.rpc('review_tour_closure',{p_closure_id:pendingAdminWorkflow.id,p_approved:approved,p_note:note,p_received_amount:amount});error=result.error;
    }
    submit.disabled=false;
    if(error){
      console.error('Action admin refusée:',{code:error.code,message:error.message,details:error.details,hint:error.hint});
      if(error.message?.includes('order_delivery_started'))return say('La commande a déjà été prise en charge. Termine-la ou utilise la procédure adaptée avant de la retirer.',true);
      if(pendingAdminWorkflow.type==='hard_delete_order')return say(`Suppression refusée : ${error.message||'erreur inconnue'}. Aucune donnée n’a été supprimée.`,true);
      if(pendingAdminWorkflow.type==='remove_tour_order'){
        const messages={order_not_in_tour:'Cette commande n’est plus affectée à une tournée.',
          tour_not_editable:'Cette tournée est déjà fermée ou annulée.',
          reservation_state_invalid:'La réservation de stock ne correspond pas à cette commande. Vérifie les mouvements avant de la retirer.',
          order_on_hold:'Cette commande est en attente. Lève sa mise en attente avant de la retirer.',
          admin_required:'Reconnecte-toi avec un compte administrateur.',
          collaborator_delivery_locked:'Cette commande collaborateur ne peut plus être déplacée.',
          collaborator_delivery_review_required:'Cette commande collaborateur ne peut plus être déplacée.'};
        return say(messages[error.message]||'Retrait impossible : '+(error.message||'erreur inconnue')+'. Aucun changement enregistré.',true);
      }
      if(error.message?.includes('insufficient_driver_cash'))return say('La remise dépasse le solde de caisse enregistré pour ce livreur. Vérifie le montant et ses mouvements.',true);
      if(error.message?.includes('tour_has_active_orders'))return say('La tournée contient une commande en attente ou en cours de livraison. Réaffecte-la avant d’annuler.',true);
      if(pendingAdminWorkflow.type==='delete_tour')return say(error.message?.includes('tour_has_history')?'Cette tournée contient des commandes ou des mouvements financiers ; elle est conservée dans l’historique.':'Cette tournée ne peut plus être supprimée. Actualise la liste et vérifie son état.',true);
      if(error.message?.includes('insufficient_available_driver_stock'))return say('Le livreur n’a pas assez de stock disponible pour réactiver ou valider cette commande.',true);
      if(error.message?.includes('driver_stock_balance_missing'))return say('Impossible de corriger cette commande : le stock de ce produit n’est pas enregistré pour le livreur.',true);
      if(error.message?.includes('cali29_order_already_operational'))return say('Cette commande est déjà liée à une tournée et ne peut pas être archivée.',true);
      if(error.message?.includes('archive_reason_required'))return say('Un motif valide est obligatoire pour archiver cette commande.',true);
      if(error.message?.includes('cali29_order_not_reviewable'))return say('Cette commande CALI29 a déjà été traitée. Actualise la file avant de réessayer.',true);
      if(error.message?.includes('stock_reservation_invalid')||error.message?.includes('reservation_state_invalid'))return say('Le stock réservé ne correspond plus à cette commande. Vérifie les mouvements de stock avant de corriger son statut.',true);
      if(error.message?.includes('order_not_assigned'))return say('Cette commande n’est plus affectée à une tournée et ne peut pas être corrigée depuis ce panneau.',true);
      if(error.message?.includes('tour_not_editable'))return say('Cette tournée est déjà clôturée ou annulée. Son statut ne peut plus être corrigé ici.',true);
      if(pendingAdminWorkflow.type==='delete_chat')return say('La discussion n’a pas pu être supprimée. Vérifie que le pont CALI29 est déployé puis réessaie.',true);
      if(['manual_collab','collab_status'].includes(pendingAdminWorkflow.type)){
        document.getElementById('adminWorkflowDescription').textContent='Validation impossible. '+error.message;
        return;
      }
      if(pendingAdminWorkflow.type==='admin_order_status')return say(`Correction refusée par Supabase : ${error.message||'erreur inconnue'}. Aucun changement n’a été enregistré.`,true);
      const message=pendingAdminWorkflow.type==='cancel_order'?'La commande n’a pas pu être annulée.':pendingAdminWorkflow.type==='set_tour_status'?'La tournée n’a pas pu être annulée. Vérifie son état actuel.':'La clôture n’a pas pu être traitée. Vérifie qu’elle est encore en attente.';
      return say(message,true);
    }
    const completed=pendingAdminWorkflow;workflowDialog.close();pendingAdminWorkflow=null;
    if(completed.type==='delete_chat'){
      if(selectedCaliChatOrder===completed.id){selectedCaliChatOrder=null;selectedCaliChatStatus=null;document.getElementById('adminChatThread').innerHTML='<p class="empty-state">Discussion supprimée. La commande reste intacte.</p>';}
      say('Discussion supprimée de la liste. La commande est conservée.');await loadCaliChats();
    }else if(completed.type==='hard_delete_order'){
      void loadCancelled();
      say('Commande supprimée définitivement. Les mouvements de stock et de caisse restent traçables.');
      await Promise.all([loadOrders(),loadCaliOrders(),loadTours(),loadClosures()]);
    }else if(completed.type==='cali_decision'){
      say(completed.decision==='validated'?'Commande CALI29 validée. Elle est maintenant disponible dans les affectations.':'Refus enregistré pour la commande CALI29.');
      await Promise.all([loadCaliOrders(),loadOrders()]);
      await syncCaliStatus();
    }else if(completed.type==='archive_cali29'){
      say('Commande retirée de la file active. Son motif reste dans l’historique.');
      await Promise.all([loadCaliOrders(),loadOrders()]);
      await syncCaliStatus();
    }else if(completed.type==='collab_status'){
      say('Statut enregistré. Caisse inchangée.');
      await Promise.all([loadOrders(),loadTours()]);
    }else if(completed.type==='manual_collab'){
      say('Commande livrée. Caisse du livreur créditée de '+euros(completed.cents)+'.');
      await Promise.all([loadOrders(),loadTours(),loadDrivers()]);
    }else if(completed.type==='admin_order_status'){
      say('Statut de la commande corrigé. Les mouvements de stock et de caisse sont tracés, et la synchronisation client est lancée.');
      await Promise.all([loadOrders(),loadCaliOrders(),loadTours()]);await syncCaliStatus();
    }else if(completed.type==='cancel_order'){
      say('Commande annulée et motif transmis.');await Promise.all([loadOrders(),loadCaliChats()]);
    }else if(completed.type==='remove_tour_order'){
      say('Commande retirée de la tournée et replacée dans la file à affecter.');
      await Promise.all([loadOrders(),loadCaliOrders(),loadTours()]);
      const removed=pendingCollaborators.find(o=>o.id===completed.id);
      if(removed){
        assignmentDraftActive=false;
        document.querySelector('[data-tab-target="orders"]')?.click();
        document.getElementById('ordersTabAssign')?.click();
        refreshAssignmentOrderOptions();
        document.getElementById('assignOrder').value='collaborator:'+removed.collaborator_request_id;
        document.getElementById('assignDriver').value='';
        refreshTourOptions(true);
        assignmentForm.scrollIntoView({block:'center'});
        say('Commande collaborateur #'+removed.order_number+' retirée. Choisis un livreur et sa tournée pour la réaffecter.');
      }
      await syncCaliStatus();
    }else if(completed.type==='set_tour_status'){
      say('Tournée annulée. Les commandes terminées restent consultables.');await loadTours();
    }else if(completed.type==='delete_tour'){
      say('Tournée vide supprimée.');await loadTours();
    }else{
      const amount=completed.approved?Number(String(data.get('received_amount')).replace(',','.')):0;
      say(completed.approved?`Clôture validée. ${euros(Math.round(amount*100))} enregistrés comme remise et déduits de la caisse du livreur.`:'Clôture renvoyée au livreur.');
      await Promise.all([loadClosures(),loadDrivers()]);
    }
  });

  function statusLabel(status){
    return ({pending:'À attribuer',assigned:'Attribuée',in_delivery:'En livraison',delivered:'Livrée',not_delivered:'Non livrée',cancelled:'Annulée'})[String(status||'').toLowerCase()]||'Statut mis à jour';
  }

  await refresh();
  // A shared draft must never submit a financial action on navigation.
  const draft=new URLSearchParams(location.hash.slice(1));
  if(draft.has('delivery')){
    const number=draft.get('delivery'),cents=Number(draft.get('cents'));
    const button=[...document.querySelectorAll('[data-admin-order-status][data-collab-tour]')]
      .find(el=>el.dataset.orderNumber===number);
    const order=ordersCache.find(o=>o.id===button?.dataset.adminOrderStatus);
    if(!button||!order||order.source_system!=='collaborator'||order.assigned_driver_id!==button.dataset.driverId||
       order.tour_id!==button.dataset.collabTour||!['assigned','in_delivery'].includes(order.status)||
       button.dataset.driver!==draft.get('driver')||Number(order.expected_total)!==Number(draft.get('price'))||
       !Number.isSafeInteger(cents)||cents<=0||cents>Number(order.expected_total)){
      say('Brouillon indisponible. Vérifie le statut, le prix et le livreur dans Tournées.',true);
    }else if(!document.querySelector('dialog[open]')){
      const b=button.dataset;
      history.replaceState(history.state,'',location.pathname+location.search);
      openAdminWorkflow({type:'manual_collab',id:order.id,driver:b.driverId,tour:b.collabTour,
        title:'Marquer livrée la commande #'+number,
        description:'Prix de la commande : '+euros(order.expected_total)+'. Seul le montant saisi sera ajouté à la caisse de '+b.driver+'. Vérifie la somme reçue avant de confirmer.',
        amount:(cents/100).toFixed(2),noteRequired:true,confirmLabel:'Valider la livraison et encaisser'});
      workflowForm.elements.note.value='Montant remis par le collaborateur'+'.';
    }
  }
  const liveLabel=document.querySelector('.workspace-sidebar-foot');
  window.tourneoRealtime(db,topic=>{
    return db.channel(topic)
      .on('postgres_changes',{event:'*',schema:'public',table:'orders'},refresh)
      .on('postgres_changes',{event:'*',schema:'public',table:'cali29_confirmed_orders'},loadCaliOrders)
      .on('postgres_changes',{event:'*',schema:'public',table:'products'},refresh)
      .on('postgres_changes',{event:'*',schema:'public',table:'stock_balances'},refresh)
      .on('postgres_changes',{event:'*',schema:'public',table:'tours'},refresh)
      .on('postgres_changes',{event:'*',schema:'public',table:'tour_closures'},refresh)
      .on('postgres_changes',{event:'*',schema:'public',table:'profiles'},refresh)
      .on('postgres_changes',{event:'*',schema:'public',table:'internal_chats'},async()=>{
        const previous=internalChats.find(chat=>chat.id===selectedInternalChatId)?.status;await loadInternalChats();
        const current=internalChats.find(chat=>chat.id===selectedInternalChatId)?.status;
        if(selectedInternalChatId&&previous&&current&&previous!==current)await showInternalChat(selectedInternalChatId);
      })
      .on('postgres_changes',{event:'*',schema:'public',table:'internal_chat_messages'},async payload=>{
        await loadInternalChats();if(selectedInternalChatId&&payload.new?.chat_id===selectedInternalChatId)await refreshInternalChatMessages(selectedInternalChatId);
      })
      .on('postgres_changes',{event:'INSERT',schema:'public',table:'admin_notifications'},payload=>{
        document.dispatchEvent(new CustomEvent('tourneo:admin-bell-refresh'));
        if(payload.new?.id&&payload.new.event_type!=='tour_ready')say(`${payload.new.title||'Nouvelle alerte'}${payload.new.body?` · ${payload.new.body}`:''}`);
        void refresh();
      });
  },connected=>{
    if(liveLabel)liveLabel.lastChild.textContent=connected?' Synchronisation Supabase':' Synchronisation périodique active';
  });
  window.setInterval(()=>{ if(document.visibilityState==='visible')void refresh(); },30000);
});

function matchesDeletionReference(input,expected){
  const value=input.trim();
  if(!value||!expected)return false;
  if(value===expected)return true;
  if(!/^CALI-[0-9]+$/i.test(expected))return false;
  const match=value.match(/^(?:CALI\s*[-‐‑–—]?\s*|#\s*)?([0-9]+)$/i);
  return !!match&&match[1].replace(/^0+(?=[0-9])/,'')===expected.slice(5).replace(/^0+(?=[0-9])/,'');
}
