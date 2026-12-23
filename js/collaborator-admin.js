document.addEventListener('DOMContentLoaded',()=>{
  const db=window.tourneoSupabase,$=id=>document.getElementById(id);
  if(!db||!$('collabAdminList'))return;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const money=n=>new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format(Number(n||0)/100);
  const say=(m,b=false)=>window.tourneoFeedback.show($('adminAlert'),m,b);
  const labels={opening:'Dette initiale',supply:'Marchandises fournies',payment:'Paiement reçu',adjustment:'Correction'};
  let declarationSnapshot='';
  async function loadDeliveryReviews(){
    const host=$('collabDeliveryReviews');if(!host)return;
    const {data:ds,error}=await db.from('collaborator_delivery_declarations').select('order_id,amount_cents,declared_at').eq('status','pending').order('declared_at');
    if(error){host.hidden=false;host.textContent='Déclarations indisponibles : '+error.message;return;}
    const snapshot=JSON.stringify((ds||[]).map(d=>[d.order_id,d.declared_at,d.amount_cents]));
    if(snapshot!==declarationSnapshot){declarationSnapshot=snapshot;document.dispatchEvent(new Event('tourneo:admin-bell-refresh'));}
    const badge=$('collabPendingCount');
    const requestCount=Number(badge?.dataset.requestCount||0);
    if(badge){badge.dataset.declarationCount=String(ds?.length||0);badge.textContent=String(requestCount+(ds?.length||0));badge.hidden=!(requestCount+(ds?.length||0));}
    host.hidden=!ds?.length;
    if(!ds?.length){host.innerHTML='';return;}
    const {data:orders}=await db.from('orders').select('id,order_number,customer_name').in('id',ds.map(d=>d.order_id));
    const names=new Map((orders||[]).map(o=>[o.id,o]));
    host.innerHTML='<h3>Encaissements à valider</h3>'+ds.map(d=>'<article class="collab-record" data-recap-row><div><button type="button" class="order-recap-link" aria-haspopup="dialog" data-recap-id="'+esc(d.order_id)+'">'+esc(names.get(d.order_id)?.customer_name||'Collaborateur')+' · #'+esc(names.get(d.order_id)?.order_number)+'</button><small>Montant déclaré par le livreur</small></div><b>'+money(d.amount_cents)+'</b><div class="collab-actions"><button class="primary-btn" data-review="'+esc(d.order_id)+'">Valider</button><button class="secondary-btn" data-refuse="'+esc(d.order_id)+'">Refuser</button></div></article>').join('');
    host.querySelectorAll('[data-review],[data-refuse]').forEach(b=>b.onclick=async()=>{
      const approve=!!b.dataset.review;
      if(!await confirmAction(approve?'Valider cet encaissement ? La dette sera réduite et la livraison clôturée.':'Refuser cette déclaration ? Le livreur pourra la saisir à nouveau.'))return;
      b.disabled=true;const {error}=await db.rpc('admin_review_collaborator_delivery',{p_order:b.dataset.review||b.dataset.refuse,p_approve:approve});b.disabled=false;
      if(error)return say(error.message==='payment_exceeds_balance'?'Montant supérieur à la dette du collaborateur.':'Validation impossible : '+error.message,true);
      say(approve?'Encaissement validé.':'Déclaration refusée.');
      document.dispatchEvent(new Event('tourneo:admin-bell-refresh'));await loadRequestQueue();
    });
  }
  async function loadRequestQueue(){
    void loadDeliveryReviews();
    const host=$('collabRequestsQueue');if(!host)return;
    const choices=new Map([...host.querySelectorAll('[data-dispatch-tour]')].map(s=>[s.dataset.dispatchTour,s.value]));
    const expanded=new Set([...host.querySelectorAll('details[open][data-collab-request]')].map(d=>d.dataset.collabRequest));
    if(!host.children.length)host.textContent='Chargement des commandes…';
    const {data,error}=await db.from('collaborator_requests').select('id,collaborator_id,items,address,amount_cents,status,created_at').order('created_at',{ascending:false}).limit(250);
    if(error){host.textContent='File indisponible : '+error.message;return;}
    const rows=data||[];
    const {data:dispatched}=await db.from('orders').select('id,collaborator_request_id,status,assigned_driver_id').eq('source_system','collaborator').limit(1000);
    const sent=new Map((dispatched||[]).map(o=>[o.collaborator_request_id,o]));
    const [{data:drivers},{data:tours}]=await Promise.all([
      db.from('profiles').select('id,full_name').eq('role','driver').eq('active',true).order('full_name'),
      db.from('tours').select('id,driver_id,status,created_at').in('status',['planned','in_progress']).order('created_at',{ascending:false})
    ]);
    const pending=rows.filter(r=>r.status==='pending').length;
    const ids=[...new Set(rows.map(r=>r.collaborator_id))];
    if(ids.length){
      const {data:profiles}=await db.from('profiles').select('id,full_name').in('id',ids);
      const names=new Map((profiles||[]).map(p=>[p.id,p.full_name]));
      rows.forEach(r=>r.profiles={full_name:names.get(r.collaborator_id)||'Collaborateur'});
    }
    const badge=$('collabPendingCount');badge.dataset.requestCount=String(pending);
    const total=pending+Number(badge.dataset.declarationCount||0);badge.textContent=String(total);badge.hidden=!total;
    host.innerHTML=rows.map(r=>{
      const state=({pending:'À valider',approved:'Validée',rejected:'Refusée'})[r.status]||r.status;
      const saved=sent.get(r.id);
      const delivery=saved?.status==='pending'?null:saved;
      const deliveryLabel=delivery?({assigned:'Attribuée',in_delivery:'En livraison',delivered:'Livrée'})[delivery.status]||delivery.status:'';
      const items=(r.items||[]).map(i=>`<li><span>${esc(i.name)}</span><strong>${esc(i.quantity)} ${esc(i.unit)}</strong></li>`).join('');
      const dispatch=r.status==='approved'&&!delivery?`<div class="collab-actions"><select data-dispatch-tour="${esc(r.id)}"><option value="">Choisir une tournée et un livreur</option>${(tours||[]).map(t=>`<option value="${esc(t.id)}" data-driver="${esc(t.driver_id)}">${esc((drivers||[]).find(d=>d.id===t.driver_id)?.full_name||'Livreur')} · ${esc(new Date(t.created_at).toLocaleDateString('fr-FR'))} · ${t.status==='planned'?'Prévue':'En cours'}</option>`).join('')}</select><button class="primary-btn" data-dispatch="${esc(r.id)}">Affecter</button></div>`:'';
      const review=r.status==='pending'?`<div class="collab-actions"><button class="primary-btn" data-approve-request="${esc(r.id)}">Valider</button><button class="secondary-btn" data-reject-request="${esc(r.id)}">Refuser</button></div>`:'';
      return `<details class="collab-order-card" data-filter-status="${esc(delivery?.status||({approved:'validated',rejected:'refused'})[r.status]||r.status)}" data-collab-request="${esc(r.id)}" ${expanded.has(r.id)?'open':''}><summary><span class="mobile-record-head"><strong>${esc(r.profiles?.full_name||'Collaborateur')}</strong><span class="collab-order-status">${esc(deliveryLabel||state)}</span></span><span class="mobile-record-meta">Collaborateur · ${esc(new Date(r.created_at).toLocaleString('fr-FR'))}</span><span class="mobile-record-address">${esc(r.address||'Adresse non renseignée')}</span><strong class="mobile-record-amount">${money(r.amount_cents)}</strong></summary><div class="collab-order-detail"><strong>Articles</strong><ul>${items||'<li>Aucun article détaillé.</li>'}</ul>${dispatch}${review}</div></details>`;
    }).join('')||'<p>Aucune commande collaborateur.</p>';
    host.querySelectorAll('[data-dispatch-tour]').forEach(s=>{const value=choices.get(s.dataset.dispatchTour);if(value&&[...s.options].some(o=>o.value===value))s.value=value;});
    host.querySelectorAll('[data-dispatch]').forEach(b=>b.onclick=async()=>{
      const select=[...host.querySelectorAll('[data-dispatch-tour]')].find(s=>s.dataset.dispatchTour===b.dataset.dispatch);
      const tour=select?.selectedOptions[0];if(!tour?.value)return say('Choisis une tournée.',true);
      if(!await confirmAction('Confier cette livraison au livreur sélectionné ? Son stock ne sera pas débité.'))return;
      b.disabled=true;const {error}=await db.rpc('admin_dispatch_collaborator_request',{p_request:b.dataset.dispatch,p_driver:tour.dataset.driver,p_tour:tour.value});b.disabled=false;
      if(error)return say('Affectation impossible : '+error.message,true);
      say('Livraison affectée.');await loadRequestQueue();
    });
    host.querySelectorAll('[data-approve-request],[data-reject-request]').forEach(b=>b.onclick=async()=>{
      const approve=!!b.dataset.approveRequest;
      if(!await confirmAction(approve?'Valider ? Le stock central sera débité et la dette augmentée.':'Refuser cette commande ?'))return;
      b.disabled=true;const {error}=await db.rpc('admin_review_collaborator_request',{p_id:b.dataset.approveRequest||b.dataset.rejectRequest,p_approve:approve});b.disabled=false;
      if(error)return say('Action refusée : '+error.message,true);
      say(approve?'Commande validée.':'Commande refusée.');await Promise.all([loadRequestQueue(),list()]);
    });
  }
  document.querySelector('[data-order-view-target="collaborators"]')?.addEventListener('click',()=>void loadRequestQueue());
  void loadRequestQueue();
  window.setInterval(()=>{if(!document.hidden){void loadRequestQueue();}},30000);
  function confirmAction(message){
    return new Promise(resolve=>{
      const dialog=document.createElement('dialog');dialog.className='collab-confirm';
      dialog.innerHTML='<h3>Confirmer l’action</h3><p></p><div class="collab-actions"><button type="button" class="secondary-btn">Retour</button><button type="button" class="primary-btn">Confirmer</button></div>';
      dialog.querySelector('p').textContent=message;
      const finish=value=>{dialog.close();dialog.remove();resolve(value);};
      const buttons=dialog.querySelectorAll('button');buttons[0].onclick=()=>finish(false);buttons[1].onclick=()=>finish(true);
      dialog.oncancel=e=>{e.preventDefault();finish(false);};document.body.append(dialog);dialog.showModal();
    });
  }
  let selected=null,products=[],people=[],revision=0;
  const tab=v=>document.dispatchEvent(new CustomEvent('admin:select-subview',{detail:{group:'collaborators',view:v}}));
  $('collabBackToList').onclick=()=>{selected=null;++revision;tab('list');void list();};
  function line(){
    const row=document.createElement('div');row.className='collab-line';
    row.innerHTML='<label>Produit<select required class="collab-product"><option value="">Choisir un produit</option>'+products.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+' · '+esc(p.unit)+'</option>').join('')+'</select></label><label>Quantité<input class="collab-qty" type="number" min="0.001" step="0.001" required></label><label>Prix par unité (€)<input class="collab-price" type="number" min="0" step="0.01" required></label><button class="secondary-btn" type="button" aria-label="Retirer ce produit">×</button>';
    row.querySelector('button').onclick=()=>row.remove();$('collabSupplyLines').append(row);
  }
  function toggleKind(){
    const supply=$('collabEntryForm').elements.kind.value==='supply';
    $('collabSupplyFields').hidden=!supply;$('collabAmountField').hidden=supply;
    $('collabSupplyFields').querySelectorAll('input,select').forEach(e=>e.disabled=!supply);
    $('collabEntryForm').elements.amount.disabled=supply;$('collabEntryForm').elements.amount.required=!supply;
  }
  async function allBalances(){
    const balances=new Map();let start=0;
    while(true){
      const {data,error}=await db.from('collaborator_entries').select('id,collaborator_id,amount_cents').order('id').range(start,start+999);
      if(error)return {balances,error};
      for(const row of data||[])balances.set(row.collaborator_id,(balances.get(row.collaborator_id)||0)+Number(row.amount_cents));
      if(!data||data.length<1000)return {balances,error:null};
      start+=1000;
    }
  }
  async function list(){
    const [{data,error},{data:p},{balances,error:balanceError}]=await Promise.all([
      db.from('profiles').select('id,full_name,username,active').eq('role','collaborator').order('full_name'),
      db.from('products').select('id,name,unit').eq('active',true).order('name'),allBalances()]);
    if(error){$('collabAdminList').textContent='Chargement impossible.';return;}
    people=data||[];products=p||[];
    $('collabAdminList').innerHTML=people.map(p=>'<button class="collab-person" type="button" data-person="'+esc(p.id)+'"><span><strong>'+esc(p.full_name)+'</strong><small>'+esc(p.username||'')+(p.active?'':' · Inactif')+'</small></span><span class="collab-person-balance"><small>Solde dû</small><strong>'+(balanceError?'Indisponible':money(balances.get(p.id)||0))+'</strong></span></button>').join('')||'<p class="empty-state">Aucun collaborateur enregistré.</p>';
    $('collabAdminList').querySelectorAll('[data-person]').forEach(b=>b.onclick=()=>open(b.dataset.person));
  }
  async function open(id){
    selected=id;const rev=++revision;tab('detail');
    $('collabAdminEmpty').hidden=true;$('collabAdminDetail').hidden=false;
    $('collabAdminTitle').textContent=people.find(p=>p.id===id)?.full_name||'Collaborateur';
    $('collabAdminBalance').textContent='Chargement…';
    $('collabEntryForm').reset();delete $('collabEntryForm').dataset.actionId;$('collabSupplyLines').replaceChildren();line();toggleKind();
    const {data,error}=await db.from('collaborator_entries').select('id,kind,amount_cents,note,created_at,collaborator_items(quantity,unit_price_cents,products(name,unit))').eq('collaborator_id',id).order('created_at',{ascending:false});
    if(rev!==revision)return;
    if(error){say('Lecture de la fiche impossible.',true);return;}
    $('collabAdminBalance').textContent=money((data||[]).reduce((s,e)=>s+Number(e.amount_cents),0));
    $('collabAdminHistory').innerHTML=(data||[]).map(e=>'<article class="collab-record"><div><strong>'+esc(labels[e.kind])+'</strong><small>'+esc(new Date(e.created_at).toLocaleString('fr-FR'))+' · '+esc(e.note)+'</small></div><b>'+money(e.amount_cents)+'</b></article>').join('')||'<p>Aucune opération.</p>';
    const {data:requests,error:requestError}=await db.from('collaborator_requests').select('id,items,amount_cents,status,created_at').eq('collaborator_id',id).order('created_at',{ascending:false});
    if(rev!==revision)return;
    const host=$('collabRequestsAdmin');
    host.innerHTML=requestError?'Demandes indisponibles.':(requests||[]).map(r=>'<article class="collab-record"><div><strong>'+esc(({pending:'À valider',approved:'Validée',rejected:'Refusée'})[r.status])+'</strong><small>'+esc(new Date(r.created_at).toLocaleString('fr-FR'))+'</small><p>'+r.items.map(i=>esc(i.name)+' · '+esc(i.quantity)+' '+esc(i.unit)).join('<br>')+'</p></div><b>'+money(r.amount_cents)+'</b>'+(r.status==='pending'?'<div class="collab-actions"><button class="primary-btn" data-approve="'+esc(r.id)+'">Valider</button><button class="secondary-btn" data-reject="'+esc(r.id)+'">Refuser</button></div>':'')+'</article>').join('')||'Aucune demande.';
    host.querySelectorAll('[data-approve],[data-reject]').forEach(b=>b.onclick=async()=>{
      const approve=!!b.dataset.approve;
      if(!await confirmAction(approve?'Valider la fourniture ? Le stock central sera débité et la dette augmentée.':'Refuser cette demande ?'))return;
      b.disabled=true;const {error}=await db.rpc('admin_review_collaborator_request',{p_id:b.dataset.approve||b.dataset.reject,p_approve:approve});b.disabled=false;
      if(error)return say(error.message==='insufficient_central_stock'?'Stock central insuffisant.':'Action refusée : '+error.message,true);
      say(approve?'Fourniture validée.':'Demande refusée.');await open(id);
    });
  }
  async function loadAvailable(){
    const [{data:orders,error},{data:cali,error:ce}]=await Promise.all([
      db.from('orders').select('id,order_number,address').eq('status','pending').is('tour_id',null).is('assigned_driver_id',null).order('created_at',{ascending:false}).limit(100),
      db.from('cali29_confirmed_orders').select('id,external_reference,delivery').eq('workflow_status','validated').is('operational_order_id',null).is('linked_tourneo_order_id',null).order('received_at',{ascending:false}).limit(100)]);
    const select=$('collabOrderSelect');select.innerHTML='<option value="">Choisir une commande</option>';
    if(error||ce){say('Liste des commandes indisponible.',true);return;}
    select.innerHTML+=(orders||[]).map(o=>'<option value="order:'+esc(o.id)+'">TOURNEO / '+esc(o.order_number)+' · '+esc(o.address)+'</option>').join('')+
      (cali||[]).map(o=>'<option value="cali:'+esc(o.id)+'">CALI29 / '+esc(o.external_reference)+'</option>').join('');
  }
  async function orderAction(id,fulfill){
    const ok=await confirmAction(fulfill?'Confirmer la fourniture ? Le stock central sera débité et la dette augmentée au prix de la commande.':'Retirer cette attribution ?');
    if(!ok)return;
    const {error}=await db.rpc(fulfill?'admin_fulfill_collaborator_order':'admin_cancel_collaborator_assignment',fulfill?{p_order:id,p_action:crypto.randomUUID()}:{p_order:id});
    if(error)return say(error.message==='insufficient_central_stock'?'Stock central insuffisant.':'Action refusée : '+error.message,true);
    say(fulfill?'Fourniture enregistrée.':'Attribution retirée.');await open(selected);
  }
  $('collabCreateForm').onsubmit=async e=>{
    e.preventDefault();const f=e.currentTarget,button=f.querySelector('button');button.disabled=true;
    const {error}=await db.functions.invoke('admin-create-collaborator',{body:Object.fromEntries(new FormData(f))});button.disabled=false;
    if(error)return say('Création impossible. Vérifie le pseudo et le mot de passe.',true);
    f.reset();say('Compte collaborateur créé.');await list();tab('list');
  };
  $('collabAddLine').onclick=line;$('collabEntryForm').elements.kind.onchange=toggleKind;
  $('collabEntryForm').onsubmit=async e=>{
    e.preventDefault();const f=e.currentTarget;if(!selected)return;
    const kind=f.elements.kind.value,items=kind==='supply'?[...$('collabSupplyLines').children].map(r=>({
      product_id:r.querySelector('.collab-product').value,quantity:Number(r.querySelector('.collab-qty').value),
      unit_price_cents:Math.round(Number(r.querySelector('.collab-price').value)*100)})):[];
    if(kind==='supply'&&(!items.length||new Set(items.map(i=>i.product_id)).size!==items.length))return say('Ajoute des produits distincts.',true);
    const amount=kind==='supply'?null:Math.round(Number(f.elements.amount.value)*100);
    f.dataset.actionId ||= crypto.randomUUID();const button=f.querySelector('button.primary-btn');button.disabled=true;
    const {error}=await db.rpc('admin_record_collaborator_entry',{p_collaborator:selected,p_kind:kind,p_amount_cents:amount,p_items:items,p_note:f.elements.note.value,p_action:f.dataset.actionId});
    button.disabled=false;if(error)return say(error.message==='insufficient_central_stock'?'Stock central disponible insuffisant.':'Opération refusée : '+error.message,true);
    say('Opération enregistrée.');await open(selected);
  };
  $('collabAssignForm').onsubmit=async e=>{
    e.preventDefault();const value=$('collabOrderSelect').value;if(!selected||!value)return;
    const [kind,id]=value.split(':');const b=e.currentTarget.querySelector('button');b.disabled=true;
    const {error}=await db.rpc('admin_assign_collaborator_order',{p_collaborator:selected,p_order:kind==='order'?id:null,p_cali:kind==='cali'?id:null});b.disabled=false;
    if(error)return say('Attribution refusée : '+error.message,true);
    say('Commande attribuée. Confirme la fourniture pour débiter le stock et inscrire la dette.');await open(selected);
  };
  $('collabOpenChat').onclick=()=>selected&&document.dispatchEvent(new CustomEvent('tourneo:collab-chat',{detail:selected}));
  document.querySelector('[data-tab-target="collaborators"]')?.addEventListener('click',()=>void list());
  document.querySelector('[data-subview-target="collaborators:list"]')?.addEventListener('click',()=>{selected=null;++revision;void list();});
  void list();
});
