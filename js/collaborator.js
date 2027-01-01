document.addEventListener('DOMContentLoaded',async()=>{
  const db=window.tourneoSupabase, $=id=>document.getElementById(id);
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const money=c=>new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format(Number(c||0)/100);
  const say=(m,b=false)=>window.tourneoFeedback.show($('collabAlert'),m,b);
  if(!db)return;
  const {data:{session}={}}=await db.auth.getSession();
  const user=session?.user;
  if(!user)return location.replace('index.html');
  const {data:profile,error:profileError}=await db.from('profiles').select('full_name,role,active').eq('id',user.id).maybeSingle();
  if(profileError){say('Vérification du compte momentanément indisponible. Réessaie sans te déconnecter.',true);return;}
  if(!profile?.active||profile.role!=='collaborator')return location.replace('index.html');
  $('collabName').textContent=profile.full_name;
  window.mountAccountBell({host:document.querySelector('.admin-user'),key:'tourneo-collaborator:'+user.id,
    load:async()=>{
      const [a,u,entries]=await Promise.all([
        db.from('collaborator_order_assignments').select('order_id,status,assigned_at,orders(order_number)').eq('collaborator_id',user.id).order('assigned_at',{ascending:false}).limit(40),
        db.rpc('internal_chat_unread_count'),
        db.from('collaborator_entries').select('id,kind,amount_cents,created_at').eq('collaborator_id',user.id).in('kind',['supply','payment']).order('created_at',{ascending:false}).limit(30)]);
      if(a.error)throw a.error;
      const rows=(a.data||[]).filter(o=>o.status==='assigned').map(o=>({id:'order:'+o.order_id+':'+o.status,title:'Commande #'+(o.orders?.order_number||''),body:({assigned:'Attribuée',fulfilled:'Fournie',cancelled:'Retirée'})[o.status],date:o.assigned_at,target:'orders'}));
      for(const e of entries.data||[])rows.unshift({id:'entry:'+e.id,title:e.kind==='supply'?'Marchandises fournies':'Paiement enregistré',body:money(Math.abs(Number(e.amount_cents))),date:e.created_at,target:e.kind==='supply'?'stock':'finance'});
      const holdNotices=await db.rpc('collaborator_hold_notifications');
      if(!holdNotices.error)for(const n of holdNotices.data||[])rows.unshift({id:n.notice_id,title:n.title,body:n.body,date:n.occurred_at,target:'orders'});
      const notices=await db.rpc('collaborator_order_notifications');
      if(!notices.error)for(const n of notices.data||[])rows.unshift({id:n.notice_id,title:n.title,body:n.body,date:n.occurred_at,target:'orders'});
      if(!u.error&&u.data>0)rows.unshift({id:'messages:'+u.data,title:'Messages internes',body:u.data+' message(s) non lu(s)',target:'chat'});
      return rows;
    },navigate:r=>document.querySelector('[data-collab-tab="'+r.target+'"]')?.click()});
  $('collabLogout').onclick=async()=>{await window.tourneoPush?.disable().catch(()=>{});await db.auth.signOut({scope:'local'});location.replace('index.html');};
  document.querySelectorAll('[data-collab-tab]').forEach(b=>b.onclick=()=>{
    document.querySelectorAll('[data-collab-view]').forEach(v=>v.hidden=v.dataset.collabView!==b.dataset.collabTab);
    document.querySelectorAll('[data-collab-tab]').forEach(t=>{const active=t.dataset.collabTab===b.dataset.collabTab;t.classList.toggle('is-active',active);if(active)t.setAttribute('aria-current','page');else t.removeAttribute('aria-current');});
    if(b.closest('.collab-mobile-nav'))window.scrollTo({top:0,behavior:'smooth'});
  });
  document.querySelectorAll('[data-tool-tab]').forEach(b=>b.onclick=()=>{
    document.querySelectorAll('[data-tool-view]').forEach(v=>v.hidden=v.dataset.toolView!==b.dataset.toolTab);
    document.querySelectorAll('[data-tool-tab]').forEach(t=>{const active=t===b;t.classList.toggle('is-active',active);t.setAttribute('aria-selected',String(active));});
  });
  document.querySelector('[data-collab-tab="summary"]')?.click();
  const labels={opening:'Dette initiale',supply:'Marchandises fournies',payment:'Paiement',adjustment:'Correction'};
  const dateLabel=new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium',timeStyle:'short'});
  let requestProducts=[],requestTiers=[],requestKey=null;
  const requestLines=$('collabRequestLines');
  const addressField=$('collabDeliveryAddress');
  const {data:savedAddress}=await db.from('collaborator_addresses').select('address').eq('user_id',user.id).maybeSingle();
  if(savedAddress?.address&&!addressField.value)addressField.value=savedAddress.address;
  document.querySelectorAll('[data-request-tab]').forEach(button=>button.onclick=()=>{
    document.querySelectorAll('[data-request-tab]').forEach(b=>{const active=b===button;b.classList.toggle('is-active',active);b.setAttribute('aria-pressed',String(active));});
    document.querySelectorAll('[data-request-view]').forEach(v=>v.hidden=v.dataset.requestView!==button.dataset.requestTab);
    if(button.dataset.requestTab==='history')void loadRequests();
  });
  const cart=[];
  function renderRequestCart(){
    const host=$('collabRequestSummary');
    host.innerHTML=cart.length?cart.map((item,index)=>'<div class="collab-request-item"><span><strong>'+esc(item.name)+'</strong><small>'+esc(item.quantity)+' '+esc(item.unit)+'</small></span><b>'+money(item.total_cents)+'</b><button type="button" class="secondary-btn" data-remove-item="'+index+'" aria-label="Retirer ce produit">×</button></div>').join(''):'Aucun produit ajouté.';
    host.querySelectorAll('[data-remove-item]').forEach(b=>b.onclick=()=>{cart.splice(Number(b.dataset.removeItem),1);renderRequestCart();});
    $('collabRequestTotal').textContent='Total · '+money(cart.reduce((sum,i)=>sum+i.total_cents,0));
  }
  function requestTotal(){
    renderRequestCart();
  }
  function requestLine(){
    const row=document.createElement('div');row.className='collab-line';
    row.innerHTML='<label>Produit<select required><option value="">Choisir</option>'+requestProducts.filter(p=>Number(p.default_price)>0).map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+' · '+esc(p.unit)+' · '+money(Number(p.default_price))+'</option>').join('')+'</select></label><label>Quantité<input type="number" min="0.001" max="100000" step="0.001" required></label><button type="button" class="secondary-btn">×</button>';
    const select=row.querySelector('select'), quantity=row.querySelector('input');
    select.innerHTML='<option value="">Choisir</option>'+requestProducts.filter(p=>requestTiers.some(t=>t.product_id===p.id)).map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+' · '+esc(p.unit)+'</option>').join('');
    const tier=document.createElement('select');select.required=false;quantity.replaceWith(tier);
    select.onchange=()=>{tier.innerHTML='<option value="">Choisir le palier</option>'+requestTiers.filter(t=>t.product_id===select.value).sort((a,b)=>a.quantity-b.quantity).map(t=>'<option value="'+esc(t.quantity)+'">'+esc(t.quantity)+' '+esc(requestProducts.find(p=>p.id===select.value)?.unit)+' · '+money(t.total_cents)+'</option>').join('');requestTotal();};
    tier.className='request-tier';
    const clear=row.querySelector('button');clear.setAttribute('aria-label','Effacer la sélection');clear.title='Effacer la sélection';
    clear.onclick=()=>{select.value='';tier.innerHTML='<option value="">Choisir le palier</option>';requestTotal();};row.oninput=()=>requestTotal();requestLines.append(row);
  }
  async function loadRequests(){
    const {data,error}=await db.from('collaborator_requests').select('id,items,amount_cents,status,created_at,orders(id,order_number,status,assigned_driver_id)').eq('collaborator_id',user.id).order('created_at',{ascending:false});
    const statusLabels={assigned:'Livreur affecté',in_delivery:'En livraison',delivered:'Livrée'};
    $('collabRequests').innerHTML=error?'Demandes indisponibles.':(data||[]).map(r=>'<article class="collab-record" data-collab-hold-order="'+esc(r.orders?.id||'')+'"><div><strong>'+esc(statusLabels[r.orders?.status]||({pending:'En attente',approved:'Validée',rejected:'Refusée'})[r.status])+'</strong><small>'+esc(dateLabel.format(new Date(r.created_at)))+'</small><p>'+r.items.map(i=>esc(i.name)+' · '+esc(i.quantity)+' '+esc(i.unit)).join('<br>')+'</p></div><b>'+money(r.amount_cents)+'</b>'+(r.orders&&['assigned','in_delivery','delivered'].includes(r.orders.status)?'<button type="button" class="secondary-btn" data-order-chat="'+esc(r.orders.id)+'">Contacter le livreur</button>':'')+'</article>').join('')||'Aucune demande.';
    $('collabRequests').querySelectorAll('[data-order-chat]').forEach(b=>b.onclick=()=>window.openCollaboratorOrderChat(b.dataset.orderChat,'Discussion de la commande'));
    window.accountBellRefresh?.();
  }
  const {data:rp,error:pe}=await db.from('products').select('id,name,unit,default_price').eq('active',true).order('name');
  const {data:tiers,error:te}=await db.from('cali29_catalog_prices').select('product_id,quantity,total_cents');
  requestTiers=tiers||[];if(te)say('Tarifs CALI29 indisponibles.',true);
  if(pe)say('Catalogue indisponible.',true);else{requestProducts=rp||[];requestLine();}
  $('collabRequestAdd').onclick=()=>{
    const row=requestLines.firstElementChild, id=row?.querySelector('select')?.value, qty=Number(row?.querySelector('.request-tier')?.value);
    const product=requestProducts.find(p=>p.id===id), tier=requestTiers.find(t=>t.product_id===id&&Number(t.quantity)===qty);
    if(!product||!tier)return say('Choisis un produit et son grammage.',true);
    if(cart.some(i=>i.product_id===id))return say('Ce produit est déjà dans le récapitulatif. Retire-le pour modifier son grammage.',true);
    cart.push({product_id:id,name:product.name,unit:product.unit,quantity:qty,total_cents:Number(tier.total_cents)});
    requestLines.replaceChildren();requestLine();renderRequestCart();
  };
  $('collabRequestForm').onsubmit=async e=>{
    e.preventDefault();const f=e.currentTarget,items=cart.map(i=>({product_id:i.product_id,quantity:i.quantity}));
    if(!items.length||new Set(items.map(i=>i.product_id)).size!==items.length)return say('Ajoute au moins un produit au récapitulatif.',true);
    const b=f.querySelector('[type=submit]'), feedback=$('collabRequestFeedback');
    const showResult=(message,bad=false)=>{feedback.textContent=message;feedback.classList.toggle('is-error',bad);feedback.hidden=false;};
    b.disabled=true;b.textContent='Envoi en cours…';showResult('Envoi de la demande…');
    requestKey ||= crypto.randomUUID();
    try{
      const {error}=await db.rpc('request_collaborator_supply_with_time',{p_items:items,p_key:requestKey,p_address:addressField.value,p_save_address:$('collabSaveAddress').checked,p_time:$('collabDesiredTime').value||null});
      if(error)throw error;
      const saved=$('collabSaveAddress').checked;
      requestKey=null;cart.length=0;requestLines.replaceChildren();requestLine();renderRequestCart();
      $('collabSaveAddress').checked=false;$('collabDesiredTime').value='';
      showResult(saved?'✓ Commande envoyée et adresse enregistrée. Elle sera préremplie à ta prochaine commande.':'✓ Demande envoyée pour validation.');
      await loadRequests();
      document.querySelector('[data-request-tab="history"]')?.click();
      feedback.scrollIntoView({block:'nearest',behavior:'smooth'});
    }catch(error){showResult('Envoi impossible. Vérifie ta connexion et réessaie.',true);}
    finally{b.disabled=false;b.textContent='Envoyer la demande';}
  };
  await loadRequests();
  async function readEntries(){
    const entries=[];
    for(let start=0;;start+=1000){
      const {data,error}=await db.from('collaborator_entries').select('id,kind,amount_cents,note,created_at,collaborator_items(quantity,unit_price_cents,products(name,unit))').order('created_at',{ascending:false}).order('id',{ascending:false}).range(start,start+999);
      if(error)return {data:null,error};
      entries.push(...(data||[]));
      if(!data||data.length<1000)return {data:entries,error:null};
    }
  }
  let chartEntries=[],chartPeriod='all';
  function renderChart(){
    const now=new Date(),start=new Date(now);
    if(chartPeriod==='month'){start.setDate(1);start.setHours(0,0,0,0);}
    else if(chartPeriod!=='all')start.setTime(now.getTime()-Number(chartPeriod)*86400000);
    const filtered=chartPeriod==='all'?chartEntries:chartEntries.filter(e=>new Date(e.created_at)>=start&&new Date(e.created_at)<=now);
    showDistribution(filtered,chartEntries);
  }
  $('collabChartPeriod').onchange=e=>{chartPeriod=e.target.value;renderChart();};
  function showDistribution(entries,allEntries){
    const supplies=entries.filter(e=>e.kind==='supply');
    const total=supplies.reduce((sum,e)=>sum+Number(e.amount_cents),0);

    const last=allEntries.filter(e=>e.kind==='supply').reduce((latest,e)=>!latest||new Date(e.created_at)>new Date(latest.created_at)?e:latest,null);
    $('collabLastSupply').textContent=last?money(last.amount_cents):'—';
    const latestTarget=$('collabLatestItems');
    if(!last){latestTarget.textContent='Aucune fourniture enregistrée.';}
    else{
      const quantity=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:3});
      latestTarget.innerHTML='<p class="collab-latest-date">'+esc(dateLabel.format(new Date(last.created_at)))+'</p>'+
        '<ul class="collab-latest-list">'+(last.collaborator_items||[]).map(i=>'<li><span><b>'+esc(i.products?.name||'Produit')+'</b><small><em class="collab-quantity">'+esc(quantity.format(Number(i.quantity)))+' '+esc(i.products?.unit||'')+'</em> · <em class="collab-unit-price">'+money(i.unit_price_cents)+'</em> / unité</small></span><strong>'+money(Math.round(Number(i.quantity)*Number(i.unit_price_cents)))+'</strong></li>').join('')+'</ul>';
    }
    const products=new Map();
    for(const entry of supplies)for(const item of entry.collaborator_items||[]){
      const name=item.products?.name||'Produit';
      const p=products.get(name)||{value:0,quantity:0,unit:item.products?.unit||''};
      p.value+=Math.round(Number(item.quantity)*Number(item.unit_price_cents));
      p.quantity+=Number(item.quantity);products.set(name,p);
    }
    const rows=[...products].filter(([,v])=>v.value>0).sort((a,b)=>b[1].value-a[1].value);
    const sum=rows.reduce((n,[,v])=>n+v.value,0);
    const target=$('collabDistribution');
    if(!sum){target.textContent='Aucune fourniture valorisée pour le moment.';return;}
    const colors=['#a88bff','#64b9ee','#5bcbb4','#e9a66e','#df82b8','#8199da'];
    let position=0;
    const parts=rows.map(([,v],i)=>{const start=position;position+=v.value/sum*100;return colors[i%colors.length]+' '+start+'% '+position+'%';});
    const quantity=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:3});
    target.innerHTML='<div class="collab-chart-layout"><div class="collab-donut" role="img" aria-label="Répartition par valeur des marchandises reçues" style="background:conic-gradient('+parts.join(',')+')"></div><ul class="collab-chart-legend">'+rows.map(([name,v],i)=>'<li><i style="background:'+colors[i%colors.length]+'"></i><span>'+esc(name)+'<small>'+esc(quantity.format(v.quantity))+' '+esc(v.unit)+' reçus · '+money(v.value)+'</small></span><b style="color:'+colors[i%colors.length]+'">'+Math.round(v.value/sum*100)+' %</b></li>').join('')+'</ul></div>';
  }
  async function load(){
    const [{data:entries,error},{data:note},{data:orders,error:orderError}]=await Promise.all([
      readEntries(),
      db.from('collaborator_notes').select('body').eq('user_id',user.id).maybeSingle(),
      db.from('collaborator_order_assignments').select('status,assigned_at,orders(order_number,address,expected_total,order_items(product_name,unit,quantity))').order('assigned_at',{ascending:false})
    ]);
    if(error){say('Impossible de lire les opérations.',true);return;}
    chartEntries=entries;renderChart();
    const balance=entries.reduce((s,e)=>s+Number(e.amount_cents),0);
    $('collabBalance').textContent=money(balance);
    $('collabFinanceBalance').textContent=money(balance);
    $('collabStockBalance').textContent=money(balance);
    $('collabStockBalance').dataset.tone=balance>0?'due':balance<0?'credit':'settled';
    $('collabFinanceBalance').dataset.tone=balance>0?'due':balance<0?'credit':'settled';
    $('collabBalance').dataset.tone=balance>0?'due':balance<0?'credit':'settled';
    const rows=entries.map(e=>`<li><div><strong>${esc(labels[e.kind])}</strong><small>${esc(new Date(e.created_at).toLocaleString('fr-FR'))} · ${esc(e.note)}</small></div><b>${money(e.amount_cents)}</b></li>`).join('');
    $('collabFinance').innerHTML=rows?`<ul class="dashboard-detail-list">${rows}</ul>`:'Aucune opération.';
    const supplies=entries.filter(e=>e.kind==='supply');
    const quantity=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:3});
    const stock=supplies.map((e,index)=>'<article class="collab-supply-card"><header><strong>'+esc(dateLabel.format(new Date(e.created_at)))+'</strong><button type="button" class="secondary-btn" data-copy-supply="'+index+'">Copier la fiche</button></header><ul>'+
      (e.collaborator_items||[]).map(i=>'<li><span>'+esc(i.products?.name||'Produit')+' · '+esc(quantity.format(Number(i.quantity)))+' '+esc(i.products?.unit||'')+'</span><b>'+money(Math.round(Number(i.quantity)*Number(i.unit_price_cents)))+'</b></li>').join('')+
      '</ul><p>Total : <b>'+money(e.amount_cents)+'</b></p></article>').join('');
    $('collabStock').innerHTML=stock||'Aucune marchandise fournie.';
    $('collabStock').querySelectorAll('[data-copy-supply]').forEach(button=>button.onclick=async()=>{
      const e=supplies[Number(button.dataset.copySupply)];if(!e)return;
      const text=['Fourniture · '+dateLabel.format(new Date(e.created_at)),
        ...(e.collaborator_items||[]).map(i=>(i.products?.name||'Produit')+' · '+quantity.format(Number(i.quantity))+' '+(i.products?.unit||'')+' · '+money(i.unit_price_cents)+'/unité · '+money(Math.round(Number(i.quantity)*Number(i.unit_price_cents)))),
        'Total : '+money(e.amount_cents)].join('\n');
      try{
        if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(text);
        else{
          const field=document.createElement('textarea');field.value=text;field.style.position='fixed';field.style.opacity='0';document.body.append(field);field.select();
          const copied=document.execCommand('copy');field.remove();button.focus();if(!copied)throw new Error('copy_failed');
        }
        say('Fiche copiée.');
      }catch{say('Copie impossible dans ce navigateur.',true);}
    });
    $('collabNote').value=note?.body||'';
    // The orders view now displays collaborator requests via loadRequests().
  }
  $('saveCollabNote').onclick=async()=>{
    const {error}=await db.from('collaborator_notes').upsert({user_id:user.id,body:$('collabNote').value,updated_at:new Date().toISOString()});
    say(error?'Note non enregistrée.':'Note enregistrée.',!!error);
  };
  let current='',stored=null,operation=null,reset=true;
  const display=()=>{$('calcDisplay').textContent=current||'0';};
  function calculate(){
    const n=Number(current||0);
    if(stored===null||!operation)return n;
    return operation==='+'?stored+n:operation==='−'?stored-n:operation==='×'?stored*n:n===0?NaN:stored/n;
  }
  for(const key of ['C','÷','×','−','+','7','8','9','4','5','6','1','2','3','0',',','=']){
    const b=document.createElement('button');b.type='button';b.className='secondary-btn';b.textContent=key;
    b.onclick=()=>{
      if(key==='C'){current='';stored=null;operation=null;reset=true;}
      else if(['+','−','×','÷','='].includes(key)){
        const n=calculate();current=Number.isFinite(n)?String(Number(n.toPrecision(12))):'';
        stored=key==='='?null:Number(current||0);operation=key==='='?null:key;reset=true;
      }else{if(reset){current='';reset=false;}if(key===','){if(!current.includes('.'))current=(current||'0')+'.';}else current+=key;}
      display();
    };$('calcKeys').append(b);
  }
  // Internal chat uses the existing participant-scoped conversations.
  let selected=null,selectedChat=null;
  const chatTab=document.querySelector('[data-collab-tab="chat"]');
  const chatBadges=[...document.querySelectorAll('[data-collab-tab="chat"]')].map(tab=>{
    const badge=document.createElement('span');badge.className='tab-badge';badge.hidden=true;tab.append(badge);return badge;
  });
  async function unread(){
    const r=await db.rpc('internal_chat_unread_count');if(r.error)return;
    const n=Number(r.data)||0;chatBadges.forEach(b=>{b.hidden=!n;b.textContent=n>99?'99+':String(n);});
  }
  async function chats(){
    const {data,error}=await db.from('internal_chats').select('id,participant_a,participant_a_name,participant_b_name,status').order('updated_at',{ascending:false});
    if(error){$('collabChatList').textContent='Discussion indisponible.';return;}
    $('collabChatList').innerHTML=(data||[]).map(c=>`<button class="secondary-btn" data-chat="${esc(c.id)}">${esc(c.participant_a===user.id?c.participant_b_name:c.participant_a_name)} · ${c.status==='open'?'Ouverte':'Clôturée'}</button>`).join('')||'Aucune discussion.';
    $('collabChatList').querySelectorAll('[data-chat]').forEach(b=>b.onclick=()=>thread(b.dataset.chat,data.find(c=>c.id===b.dataset.chat)));
    if(selected){const chat=(data||[]).find(c=>c.id===selected);if(chat)selectedChat=chat;}
  }
  async function thread(id,chat){
    selected=id;selectedChat=chat;
    void db.rpc('mark_internal_chat_read',{p_chat:id}).then(()=>unread());
    const {data,error}=await db.from('internal_chat_messages').select('id,sender_id,sender_name,body,attachment_path,created_at').eq('chat_id',id).order('created_at');
    if(selected!==id)return;
    if(!error&&!document.hidden)void db.rpc('mark_internal_chat_read',{p_chat:id});
    if(error){$('collabChatThread').textContent='Lecture impossible.';return;}
    const paths=(data||[]).filter(m=>m.attachment_path).map(m=>m.attachment_path);
    const signed=paths.length?(await db.storage.from('internal-chat-attachments').createSignedUrls(paths,3600)).data||[]:[];
    if(selected!==id)return;
    const urls=new Map(signed.map(x=>[x.path,x.signedUrl]));
    const draft=$('collabMessageForm')?.elements.body.value||'';
    $('collabChatThread').innerHTML=(data||[]).map(m=>`<article class="internal-chat-message ${m.sender_id===user.id?'is-own':''}"><strong>${esc(m.sender_name)}</strong>${m.attachment_path&&urls.get(m.attachment_path)?`<img class="chat-attachment" src="${esc(urls.get(m.attachment_path))}" alt="Photo partagée">`:''}<small>${esc(new Date(m.created_at).toLocaleString('fr-FR'))}</small><p>${esc(m.body)}</p>${window.chatReceipt?.('internal',m.id)||''}</article>`).join('')+
      (chat.status==='open'?'<form id="collabMessageForm"><textarea name="body" maxlength="500" placeholder="Écrire un message…"></textarea><label>Photo facultative<input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif"></label><button class="primary-btn">Envoyer</button></form>':'Discussion clôturée.');
    if($('collabMessageForm')){
      $('collabMessageForm').elements.body.value=draft;
      $('collabMessageForm').onsubmit=async e=>{
        e.preventDefault();const form=e.currentTarget,fields=new FormData(form),body=String(fields.get('body')||'').trim(),file=fields.get('image');
        if(!body&&!file?.size)return;
        const button=form.querySelector('button');button.disabled=true;
        try{
          let result;
          if(file?.size){
            const blob=await window.tourneoCompressChatImage(file),path=id+'/'+crypto.randomUUID()+'.jpg';
            const upload=await db.storage.from('internal-chat-attachments').upload(path,blob,{contentType:blob.type,upsert:false});
            if(upload.error)throw upload.error;
            result=await db.rpc('send_internal_chat_attachment',{p_chat_id:id,p_path:path,p_body:body});
          }else result=await db.rpc('send_internal_chat_message',{p_chat_id:id,p_body:body});
          if(result.error)throw result.error;
          form.reset();await thread(id,chat);
        }catch(error){say(error?.photo?error.message:'Message non envoyé. Vérifie la discussion et la photo.',true);}
        finally{button.disabled=false;}
      };
    }
  }
  let chartRefreshing=false;
  async function refreshChart(){
    if(chartRefreshing)return;
    chartRefreshing=true;
    try{const r=await readEntries();if(!r.error){
      chartEntries=r.data;renderChart();
      const last=r.data.find(e=>e.kind==='supply');
      $('collabLastSupply').textContent=last?money(last.amount_cents):'—';
      $('collabLatestItems').innerHTML=last?'<p>'+esc(dateLabel.format(new Date(last.created_at)))+'</p><ul class="collab-latest-list">'+(last.collaborator_items||[]).map(i=>'<li><span><b>'+esc(i.products?.name||'Produit')+'</b><small>'+esc(i.quantity)+' '+esc(i.products?.unit||'')+' · '+money(i.unit_price_cents)+' / unité</small></span><strong>'+money(Math.round(Number(i.quantity)*Number(i.unit_price_cents)))+'</strong></li>').join('')+'</ul>':'Aucune fourniture enregistrée.';
      const balance=r.data.reduce((sum,e)=>sum+Number(e.amount_cents),0);
      for(const id of ['collabBalance','collabFinanceBalance','collabStockBalance']){
        const el=$(id);if(!el)continue;el.textContent=money(balance);
        el.dataset.tone=balance>0?'due':balance<0?'credit':'settled';
      }
      $('collabFinance').innerHTML=r.data.length?'<ul class="dashboard-detail-list">'+r.data.map(e=>'<li><div><strong>'+esc(labels[e.kind])+'</strong><small>'+esc(new Date(e.created_at).toLocaleString('fr-FR'))+' · '+esc(e.note)+'</small></div><b>'+money(e.amount_cents)+'</b></li>').join('')+'</ul>':'Aucune opération.';
    }}
    finally{chartRefreshing=false;}
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshChart();});
  await Promise.all([load(),chats(),unread()]);
  setInterval(async()=>{
    if(document.visibilityState!=='visible')return;
    void unread();
    void refreshChart();
    void loadRequests();
    window.accountBellRefresh?.();
    await chats();
    const form=$('collabMessageForm');
    if(selected&&selectedChat&&!form?.elements.image.files.length&&!form?.elements.body.value)await thread(selected,selectedChat);
  },30000);
});
