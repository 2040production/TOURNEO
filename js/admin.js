<<<<<<< HEAD
document.addEventListener('DOMContentLoaded', async () => {
  const db = window.tourneoSupabase;
  const alertBox = document.getElementById('adminAlert');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const euros = value => new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format((Number(value)||0)/100);
  const date = value => new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value));
  const say = (message, bad=false) => { alertBox.textContent=message; alertBox.hidden=false; alertBox.classList.toggle('is-error',bad); };
  let productCatalog=[], driversCache=[], toursCache=[], ordersCache=[];
  if (!db) return say('Supabase ne démarre pas. Vérifie la configuration et recharge.', true);

  const { data: sessionData } = await db.auth.getSession();
  const user = sessionData.session?.user;
  if (!user) return location.replace('index.html');
  const { data: profile, error: profileError } = await db.from('profiles').select('full_name,role,active').eq('id',user.id).maybeSingle();
  if (profileError || !profile?.active || profile.role !== 'admin') {
    await db.auth.signOut();
    return location.replace('index.html');
  }
  document.getElementById('adminName').textContent = profile.full_name || user.email;
  document.getElementById('adminLogout').addEventListener('click', async () => { await db.auth.signOut(); location.replace('index.html'); });

  async function loadOrders() {
    const body = document.getElementById('ordersTable');
    const { data, error } = await db.from('orders').select('id,order_number,address,status,expected_total,created_at').order('created_at',{ascending:false}).limit(250);
    if (error) { body.innerHTML='<tr><td colspan="6">Chargement impossible. Vérifie les droits Data API.</td></tr>'; throw error; }
    const orders = data || [];
    ordersCache=orders;
    const today = new Date().toLocaleDateString('sv-SE');
    document.getElementById('statToday').textContent=orders.filter(o=>new Date(o.created_at).toLocaleDateString('sv-SE')===today).length;
    document.getElementById('statPending').textContent=orders.filter(o=>o.status==='pending').length;
    document.getElementById('statDelivery').textContent=orders.filter(o=>o.status==='in_delivery').length;
    document.getElementById('statRevenue').textContent=euros(orders.reduce((sum,o)=>sum+Number(o.expected_total||0),0));
    body.innerHTML=orders.length ? orders.map(o=>`<tr><td>#${escape(o.order_number)}</td><td>${escape(o.address)}</td><td>${euros(o.expected_total)}</td><td><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span></td><td>${date(o.created_at)}</td><td>${['pending','assigned','in_delivery'].includes(o.status)?`<button class="text-btn admin-cancel" type="button" data-id="${escape(o.id)}">Annuler</button>`:''}</td></tr>`).join('') : '<tr><td colspan="6">Aucune commande. Tu peux créer la première ci-dessus.</td></tr>';
    document.getElementById('assignOrder').innerHTML=orders.filter(o=>['pending','assigned','not_delivered'].includes(o.status)).map(o=>`<option value="${escape(o.id)}">#${escape(o.order_number)} · ${escape(statusLabel(o.status))}</option>`).join('')||'<option value="">Aucune commande à affecter</option>';
  }
  async function loadProducts() {
    const list=document.getElementById('productsList');
    const {data,error}=await db.from('products').select('id,name,unit,default_price,active').order('name').limit(300);
    if(error){list.innerHTML='<li>Lecture du catalogue impossible.</li>'; throw error;}
    productCatalog=data||[];
    list.innerHTML=data?.length?data.map(p=>`<li><span><strong>${escape(p.name)}</strong><small>${escape(p.unit)} · ${euros(p.default_price)}</small></span><i class="${p.active?'is-active':'is-inactive'}">${p.active?'Actif':'Inactif'}</i></li>`).join(''):'<li>Aucun produit au catalogue.</li>';
    document.getElementById('stockProduct').innerHTML=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('')||'<option value="">Aucun produit actif</option>';
    refreshOrderLinesOptions();
  }
  async function loadDrivers() {
    const list=document.getElementById('driversList');
    const {data,error}=await db.from('profiles').select('id,full_name,active').eq('role','driver').order('full_name').limit(200);
    if(error){list.innerHTML='<li>Lecture des livreurs impossible.</li>'; throw error;}
    const drivers=data||[];
    driversCache=drivers.filter(d=>d.active);
    document.getElementById('statDrivers').textContent=drivers.filter(d=>d.active).length;
    list.innerHTML=drivers.length?drivers.map(d=>`<li><span><strong>${escape(d.full_name)}</strong></span><i class="${d.active?'is-active':'is-inactive'}">${d.active?'Actif':'Inactif'}</i></li>`).join(''):'<li>Aucun profil livreur.</li>';
    const options=driversCache.map(d=>`<option value="${escape(d.id)}">${escape(d.full_name)}</option>`).join('')||'<option value="">Aucun livreur actif</option>';
    ['tourDriver','assignDriver','stockDriver'].forEach(id=>document.getElementById(id).innerHTML=options);
    refreshTourOptions();
  }
  async function loadTours(){
    const body=document.getElementById('toursTable');
    const {data,error}=await db.from('tours').select('id,driver_id,status,created_at,profiles!tours_driver_id_fkey(full_name)').in('status',['planned','in_progress']).order('created_at',{ascending:false}).limit(150);
    if(error){body.innerHTML='<tr><td colspan="3">Chargement des tournées impossible.</td></tr>';throw error;}
    toursCache=data||[];
    body.innerHTML=toursCache.length?toursCache.map(t=>`<tr><td>${escape(t.profiles?.full_name||'Livreur')}</td><td>${t.status==='in_progress'?'En cours':'Prévue'}</td><td>${date(t.created_at)}</td></tr>`).join(''):'<tr><td colspan="3">Aucune tournée ouverte.</td></tr>';
    refreshTourOptions();
  }
  function refreshTourOptions(){
    const driverId=document.getElementById('assignDriver')?.value;
    const list=toursCache.filter(t=>!driverId||t.driver_id===driverId);
    document.getElementById('assignTour').innerHTML=list.map(t=>`<option value="${escape(t.id)}">${escape(t.profiles?.full_name||'Livreur')} · ${t.status==='in_progress'?'En cours':'Prévue'}</option>`).join('')||'<option value="">Crée une tournée pour ce livreur</option>';
  }
  function refreshOrderLinesOptions(){
    const lines=document.querySelectorAll('.order-line');
    const options=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}" data-name="${escape(p.name)}" data-unit="${escape(p.unit)}" data-price="${escape(Number(p.default_price)/100)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('');
    lines.forEach(line=>{const select=line.querySelector('[name="product_id"]');const previous=select.value;select.innerHTML=options||'<option value="">Ajoute d’abord un produit au catalogue</option>';if(previous)select.value=previous;});
  }
  function addOrderLine(){
    const row=document.createElement('div');row.className='order-line';
    const options=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}" data-unit="${escape(p.unit)}" data-price="${escape(Number(p.default_price)/100)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('');
    row.innerHTML=`<label>Produit<select name="product_id" required>${options||'<option value="">Ajoute un produit</option>'}</select></label><label>Quantité<input name="quantity" type="number" min="0.001" step="0.001" value="1" required></label><label>Prix unitaire (€)<input name="unit_price" type="number" min="0" step="0.01" value="0" required></label><button class="remove-line" type="button" aria-label="Retirer cet article">×</button>`;
    document.getElementById('orderLines').appendChild(row);
    const select=row.querySelector('select');if(select.selectedOptions[0])row.querySelector('[name="unit_price"]').value=select.selectedOptions[0].dataset.price||'0';
  }
  async function loadCentralStock(){
    const body=document.getElementById('centralStock');
    const {data,error}=await db.from('stock_balances').select('location,driver_id,quantity_on_hand,quantity_reserved,products(name,unit),profiles(full_name)').order('updated_at',{ascending:false}).limit(500);
    if(error){body.innerHTML='<tr><td colspan="3">Stocks indisponibles.</td></tr>';throw error;}
    body.innerHTML=data?.length?data.map(r=>`<tr><td>${r.location==='central'?'Réserve générale':escape(r.profiles?.full_name||'Livreur')}</td><td>${escape(r.products?.name||'Produit')} · ${escape(r.products?.unit||'')}</td><td>${escape(Number(r.quantity_on_hand)-Number(r.quantity_reserved||0))}${Number(r.quantity_reserved||0)>0?` <small>(${escape(r.quantity_reserved)} réservé)</small>`:''}</td></tr>`).join(''):'<tr><td colspan="3">Aucun stock enregistré. Ajoute une réception ci-dessus.</td></tr>';
  }
  async function loadClosures(){
    const body=document.getElementById('closuresTable');
    const {data,error}=await db.from('tour_closures').select('id,expected_cash,actual_cash,variance,driver_note,submitted_at,profiles!tour_closures_driver_id_fkey(full_name)').eq('status','submitted').order('submitted_at',{ascending:false}).limit(100);
    if(error){body.innerHTML='<tr><td colspan="6">Clôtures indisponibles.</td></tr>';throw error;}
    body.innerHTML=data?.length?data.map(c=>`<tr><td>${escape(c.profiles?.full_name||'Livreur')}</td><td>${euros(c.expected_cash)}</td><td>${euros(c.actual_cash)}</td><td>${euros(c.variance)}</td><td>${escape(c.driver_note||'—')}</td><td><button class="text-btn" data-review="${escape(c.id)}" data-approved="true">Valider</button> <button class="text-btn admin-cancel" data-review="${escape(c.id)}" data-approved="false">Renvoyer</button></td></tr>`).join(''):'<tr><td colspan="6">Aucune clôture en attente.</td></tr>';
  }
  async function refresh() {
    document.getElementById('refreshAdmin').disabled=true;
    try { await Promise.all([loadOrders(),loadProducts(),loadDrivers(),loadTours(),loadCentralStock(),loadClosures()]); alertBox.hidden=true; }
    catch(error) { console.error(error); say('Certaines données n’ont pas pu être chargées. Recharge ou vérifie la configuration Supabase.',true); }
    finally { document.getElementById('refreshAdmin').disabled=false; }
  }
  document.getElementById('refreshAdmin').addEventListener('click',refresh);
  document.getElementById('productForm').addEventListener('submit',async event=>{
    event.preventDefault(); const form=event.currentTarget; const values=Object.fromEntries(new FormData(form));
    const {error}=await db.from('products').insert({name:values.name.trim(),unit:values.unit.trim(),default_price:Math.round((Number(values.default_price)||0)*100)});
    if(error) return say(error.code==='23505'?'Ce produit et cette unité existent déjà.':'Produit non ajouté. Vérifie les champs et les droits Supabase.',true);
    form.reset(); form.elements.default_price.value='0'; say('Produit ajouté au catalogue.'); await loadProducts();
  });
  document.getElementById('addOrderLine').addEventListener('click',addOrderLine);
  document.getElementById('assignDriver').addEventListener('change',refreshTourOptions);
  document.getElementById('orderLines').addEventListener('change',event=>{
    const line=event.target.closest('.order-line'); if(!line)return;
    if(event.target.matches('[name="product_id"]'))line.querySelector('[name="unit_price"]').value=event.target.selectedOptions[0]?.dataset.price||'0';
    updateOrderTotal();
  });
  document.getElementById('orderLines').addEventListener('input',updateOrderTotal);
  document.getElementById('orderLines').addEventListener('click',event=>{
    if(!event.target.matches('.remove-line'))return;event.target.closest('.order-line').remove();updateOrderTotal();
  });
  function updateOrderTotal(){
    const total=[...document.querySelectorAll('.order-line')].reduce((sum,line)=>sum+(Number(line.querySelector('[name="quantity"]').value)||0)*(Number(line.querySelector('[name="unit_price"]').value)||0),0);
    document.getElementById('orderTotal').value=total.toFixed(2);
  }
  document.getElementById('orderForm').addEventListener('submit',async event=>{
    event.preventDefault(); const form=event.currentTarget; const v=Object.fromEntries(new FormData(form));
    const items=[...document.querySelectorAll('.order-line')].map(line=>({product_id:line.querySelector('[name="product_id"]').value,quantity:Number(line.querySelector('[name="quantity"]').value),unit_price:Number(line.querySelector('[name="unit_price"]').value)}));
    if(!items.length)return say('Ajoute au moins un article à la commande.',true);
    const {error}=await db.rpc('create_order_with_items',{p_customer_name:'Sans nom',p_address:v.address.trim(),p_instructions:v.instructions.trim(),p_expected_total:Number(v.expected_total),p_items:items});
    if(error){console.error(error);return say('Commande non créée : vérifie que la migration des fonctions métier est installée et que les champs sont valides.',true);}
    form.reset();document.getElementById('orderLines').replaceChildren();document.getElementById('orderTotal').value='0';say('Commande et articles enregistrés dans Supabase.');await Promise.all([loadOrders(),loadClosures()]);
  });
  document.getElementById('tourForm').addEventListener('submit',async event=>{
    event.preventDefault();const driverId=new FormData(event.currentTarget).get('driver_id');
    const {error}=await db.rpc('create_tour',{p_driver_id:driverId});
    if(error)return say('Tournée non créée : vérifie que la migration des fonctions métier est installée.',true);
    say('Tournée créée.');await loadTours();
  });
  document.getElementById('assignForm').addEventListener('submit',async event=>{
    event.preventDefault();const v=Object.fromEntries(new FormData(event.currentTarget));
    const {error}=await db.rpc('assign_order',{p_order_id:v.order_id,p_driver_id:v.driver_id,p_tour_id:v.tour_id});
    if(error){console.error(error);const msg=error.message?.includes('insufficient_driver_stock')?'Stock disponible insuffisant pour cette affectation.':'Affectation refusée : vérifie la tournée, les articles, le stock et la migration RPC.';return say(msg,true);}
    say('Commande affectée et stock réservé.');await Promise.all([loadOrders(),loadTours(),loadCentralStock()]);
  });
  const stockOperation=document.getElementById('stockOperation');
  const stockDriverField=document.getElementById('stockDriverField');
  function updateStockForm(){
    const needsDriver=stockOperation.value!=='receive_central_stock';
    stockDriverField.hidden=!needsDriver;
    stockDriverField.style.display=needsDriver?'':'none';
    document.getElementById('stockDriver').required=needsDriver;
  }
  stockOperation.addEventListener('change',updateStockForm);
  updateStockForm();
  document.getElementById('stockForm').addEventListener('submit',async event=>{
    event.preventDefault();const v=Object.fromEntries(new FormData(event.currentTarget));
    const args={p_product_id:v.product_id,p_quantity:Number(v.quantity),p_note:v.note||''};
    if(v.operation!=='receive_central_stock')args.p_driver_id=v.driver_id;
    const {error}=await db.rpc(v.operation,args);
    if(error){console.error(error);return say('Mouvement refusé : quantité, stock disponible ou migration RPC à vérifier.',true);}
    say(v.operation==='receive_central_stock'?'Quantité ajoutée à la réserve générale.':v.operation==='restock_driver'?'Stock transféré au livreur.':'Stock retourné à la réserve générale.');event.currentTarget.elements.quantity.value='';event.currentTarget.elements.note.value='';await loadCentralStock();
  });
  document.getElementById('closuresTable').addEventListener('click',async event=>{
    const button=event.target.closest('[data-review]');if(!button)return;
    const approved=button.dataset.approved==='true';const note=prompt(approved?'Commentaire de validation (facultatif)':'Motif du retour demandé :','')||'';
    const {error}=await db.rpc('review_tour_closure',{p_closure_id:button.dataset.review,p_approved:approved,p_note:note});
    if(error)return say('La clôture n’a pas pu être traitée. Vérifie qu’elle est encore en attente.',true);
    say(approved?'Clôture validée.':'Clôture renvoyée au livreur.');await loadClosures();
  });
  document.getElementById('ordersTable').addEventListener('click',async event=>{
    const button=event.target.closest('[data-id]'); if(!button) return;
    const id=button.dataset.id; if(!confirm('Annuler cette commande ? Elle restera dans l’historique.')) return;
    const note=prompt('Motif de l’annulation (facultatif) :','')||'';
    const {error}=await db.rpc('cancel_order',{p_order_id:id,p_note:note});
    if(error) return say('La commande n’a pas pu être annulée.',true);
    say('Commande annulée.'); await loadOrders();
  });
  function statusLabel(status){return ({pending:'À attribuer',assigned:'Attribuée',in_delivery:'En livraison',delivered:'Livrée',not_delivered:'Non livrée',cancelled:'Annulée'})[status]||status;}
  await refresh();
  db.channel('tourneo-admin-live').on('postgres_changes',{event:'*',schema:'public',table:'orders'},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'products'},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'stock_balances'},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'tours'},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'tour_closures'},refresh).subscribe();
});
=======
document.addEventListener('DOMContentLoaded', async () => {
  const db = window.tourneoSupabase;
  const alertBox = document.getElementById('adminAlert');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const euros = value => new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format((Number(value)||0)/100);
  const date = value => new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value));
  const say = (message, bad=false) => { alertBox.textContent=message; alertBox.hidden=false; alertBox.classList.toggle('is-error',bad); };
  let productCatalog=[], driversCache=[], toursCache=[], ordersCache=[], stockRows=[], stockChart=null;
  if (!db) return say('Supabase ne démarre pas. Vérifie la configuration et recharge.', true);

  const { data: sessionData } = await db.auth.getSession();
  const user = sessionData.session?.user;
  if (!user) return location.replace('index.html');
  const { data: profile, error: profileError } = await db.from('profiles').select('full_name,role,active').eq('id',user.id).maybeSingle();
  if (profileError || !profile?.active || profile.role !== 'admin') {
    await db.auth.signOut();
    return location.replace('index.html');
  }
  document.getElementById('adminName').textContent = profile.full_name || user.email;
  document.getElementById('adminLogout').addEventListener('click', async () => { await db.auth.signOut(); location.replace('index.html'); });

  async function loadOrders() {
    const body = document.getElementById('ordersTable');
    const { data, error } = await db.from('orders').select('id,order_number,address,status,expected_total,created_at').order('created_at',{ascending:false}).limit(250);
    if (error) { body.innerHTML='<tr><td colspan="6">Chargement impossible. Vérifie les droits Data API.</td></tr>'; throw error; }
    const orders = data || [];
    ordersCache=orders;
    const today = new Date().toLocaleDateString('sv-SE');
    document.getElementById('statToday').textContent=orders.filter(o=>new Date(o.created_at).toLocaleDateString('sv-SE')===today).length;
    document.getElementById('statPending').textContent=orders.filter(o=>o.status==='pending').length;
    document.getElementById('statDelivery').textContent=orders.filter(o=>o.status==='in_delivery').length;
    document.getElementById('statRevenue').textContent=euros(orders.reduce((sum,o)=>sum+Number(o.expected_total||0),0));
    body.innerHTML=orders.length ? orders.map(o=>`<tr><td>#${escape(o.order_number)}</td><td>${escape(o.address)}</td><td>${euros(o.expected_total)}</td><td><span class="order-status status-${escape(o.status)}">${escape(statusLabel(o.status))}</span></td><td>${date(o.created_at)}</td><td>${['pending','assigned','in_delivery'].includes(o.status)?`<button class="text-btn admin-cancel" type="button" data-id="${escape(o.id)}">Annuler</button>`:''}</td></tr>`).join('') : '<tr><td colspan="6">Aucune commande. Tu peux créer la première ci-dessus.</td></tr>';
    document.getElementById('assignOrder').innerHTML=orders.filter(o=>['pending','assigned','not_delivered'].includes(o.status)).map(o=>`<option value="${escape(o.id)}">#${escape(o.order_number)} · ${escape(statusLabel(o.status))}</option>`).join('')||'<option value="">Aucune commande à affecter</option>';
  }
  async function loadProducts() {
    const list=document.getElementById('productsList');
    const {data,error}=await db.from('products').select('id,name,unit,default_price,active').order('name').limit(300);
    if(error){list.innerHTML='<li>Lecture du catalogue impossible.</li>'; throw error;}
    productCatalog=data||[];
    list.innerHTML=data?.length?data.map(p=>`<li><span><strong>${escape(p.name)}</strong><small>${escape(p.unit)} · ${euros(p.default_price)}</small></span><i class="${p.active?'is-active':'is-inactive'}">${p.active?'Actif':'Inactif'}</i></li>`).join(''):'<li>Aucun produit au catalogue.</li>';
    document.getElementById('stockProduct').innerHTML=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('')||'<option value="">Aucun produit actif</option>';
    const chartSelect=document.getElementById('stockChartProduct');const chartPrevious=chartSelect.value;chartSelect.innerHTML=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('')||'<option value="">Aucun produit actif</option>';if(chartPrevious&&productCatalog.some(p=>p.id===chartPrevious&&p.active))chartSelect.value=chartPrevious;if(stockRows.length)renderStockChart();
    refreshOrderLinesOptions();
  }
  async function loadDrivers() {
    const list=document.getElementById('driversList');
    const {data,error}=await db.from('profiles').select('id,full_name,active').eq('role','driver').order('full_name').limit(200);
    if(error){list.innerHTML='<li>Lecture des livreurs impossible.</li>'; throw error;}
    const drivers=data||[];
    driversCache=drivers.filter(d=>d.active);
    document.getElementById('statDrivers').textContent=drivers.filter(d=>d.active).length;
    list.innerHTML=drivers.length?drivers.map(d=>`<li><span><strong>${escape(d.full_name)}</strong></span><i class="${d.active?'is-active':'is-inactive'}">${d.active?'Actif':'Inactif'}</i></li>`).join(''):'<li>Aucun profil livreur.</li>';
    const options=driversCache.map(d=>`<option value="${escape(d.id)}">${escape(d.full_name)}</option>`).join('')||'<option value="">Aucun livreur actif</option>';
    ['tourDriver','assignDriver','stockDriver'].forEach(id=>document.getElementById(id).innerHTML=options);
    refreshTourOptions();
  }
  async function loadTours(){
    const body=document.getElementById('toursTable');
    const {data,error}=await db.from('tours').select('id,driver_id,status,created_at,profiles!tours_driver_id_fkey(full_name)').in('status',['planned','in_progress']).order('created_at',{ascending:false}).limit(150);
    if(error){body.innerHTML='<tr><td colspan="3">Chargement des tournées impossible.</td></tr>';throw error;}
    toursCache=data||[];
    body.innerHTML=toursCache.length?toursCache.map(t=>`<tr><td>${escape(t.profiles?.full_name||'Livreur')}</td><td>${t.status==='in_progress'?'En cours':'Prévue'}</td><td>${date(t.created_at)}</td></tr>`).join(''):'<tr><td colspan="3">Aucune tournée ouverte.</td></tr>';
    refreshTourOptions();
  }
  function refreshTourOptions(){
    const driverId=document.getElementById('assignDriver')?.value;
    const list=toursCache.filter(t=>!driverId||t.driver_id===driverId);
    document.getElementById('assignTour').innerHTML=list.map(t=>`<option value="${escape(t.id)}">${escape(t.profiles?.full_name||'Livreur')} · ${t.status==='in_progress'?'En cours':'Prévue'}</option>`).join('')||'<option value="">Crée une tournée pour ce livreur</option>';
  }
  function refreshOrderLinesOptions(){
    const lines=document.querySelectorAll('.order-line');
    const options=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}" data-name="${escape(p.name)}" data-unit="${escape(p.unit)}" data-price="${escape(Number(p.default_price)/100)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('');
    lines.forEach(line=>{const select=line.querySelector('[name="product_id"]');const previous=select.value;select.innerHTML=options||'<option value="">Ajoute d’abord un produit au catalogue</option>';if(previous)select.value=previous;});
  }
  function addOrderLine(){
    const row=document.createElement('div');row.className='order-line';
    const options=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}" data-unit="${escape(p.unit)}" data-price="${escape(Number(p.default_price)/100)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('');
    row.innerHTML=`<label>Produit<select name="product_id" required>${options||'<option value="">Ajoute un produit</option>'}</select></label><label>Quantité<input name="quantity" type="number" min="0.001" step="0.001" value="1" required></label><label>Prix unitaire (€)<input name="unit_price" type="number" min="0" step="0.01" value="0" required></label><button class="remove-line" type="button" aria-label="Retirer cet article">×</button>`;
    document.getElementById('orderLines').appendChild(row);
    const select=row.querySelector('select');if(select.selectedOptions[0])row.querySelector('[name="unit_price"]').value=select.selectedOptions[0].dataset.price||'0';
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
    const labels=[...grouped.keys()], values=[...grouped.values()];
    const empty=document.getElementById('stockChartEmpty');
    empty.hidden=values.some(v=>v>0);
    document.getElementById('stockChartLegend').innerHTML=labels.map((label,i)=>`<div class="stock-legend-item"><span class="stock-legend-dot" style="--legend-index:${i}"></span><span>${escape(label)}</span><strong>${values[i].toLocaleString('fr-FR')} ${escape(product?.unit||'')}</strong></div>`).join('')||'<span class="stock-legend-muted">Aucun emplacement pour ce produit.</span>';
    if(!window.Chart)return;
    const canvas=document.getElementById('stockDistributionChart');
    if(stockChart)stockChart.destroy();
    stockChart=new Chart(canvas,{type:'doughnut',data:{labels,datasets:[{data:values,backgroundColor:['#9272f5','#42c9a0','#5b9de8','#f0b35b','#e879a8','#70c6d8','#a6b0c5'],borderColor:'#151d30',borderWidth:4,hoverOffset:7}]},options:{responsive:true,maintainAspectRatio:false,cutout:'72%',plugins:{legend:{display:false},tooltip:{callbacks:{label:ctx=>`${ctx.label}: ${Number(ctx.raw).toLocaleString('fr-FR')} ${product?.unit||''}`}}}}});
  }
  async function loadCentralStock(){
    const body=document.getElementById('centralStock');
    const {data,error}=await db.from('stock_balances').select('product_id,location,driver_id,quantity_on_hand,quantity_reserved,products(name,unit),profiles(full_name)').order('updated_at',{ascending:false}).limit(500);
    if(error){body.innerHTML='<tr><td colspan="3">Stocks indisponibles.</td></tr>';throw error;}
    stockRows=data||[];
    body.innerHTML=stockRows.length?stockRows.map(r=>{const available=Number(r.quantity_on_hand)-Number(r.quantity_reserved||0);return `<tr><td>${r.location==='central'?'Réserve générale':escape(r.profiles?.full_name||'Livreur')}</td><td>${escape(r.products?.name||'Produit')} <small>${escape(r.products?.unit||'')}</small></td><td><strong>${available.toLocaleString('fr-FR',{maximumFractionDigits:3})}</strong>${Number(r.quantity_reserved||0)>0?` <small>${escape(r.quantity_reserved)} réservé</small>`:''}</td></tr>`}).join(''):'<tr><td colspan="3">Aucun stock enregistré. Ajoute une réception ci-dessus.</td></tr>';
    document.getElementById('stockLineCount').textContent=`${stockRows.length} ligne${stockRows.length>1?'s':''}`;
    const chartSelect=document.getElementById('stockChartProduct');
    const previous=chartSelect.value;
    chartSelect.innerHTML=productCatalog.filter(p=>p.active).map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.unit)}</option>`).join('')||'<option value="">Aucun produit actif</option>';
    if(previous&&productCatalog.some(p=>p.id===previous&&p.active))chartSelect.value=previous;
    renderStockChart();
  }
  document.getElementById('stockChartProduct').addEventListener('change',renderStockChart);
  async function loadClosures(){
    const body=document.getElementById('closuresTable');
    const {data,error}=await db.from('tour_closures').select('id,expected_cash,actual_cash,variance,driver_note,submitted_at,profiles!tour_closures_driver_id_fkey(full_name)').eq('status','submitted').order('submitted_at',{ascending:false}).limit(100);
    if(error){body.innerHTML='<tr><td colspan="6">Clôtures indisponibles.</td></tr>';throw error;}
    body.innerHTML=data?.length?data.map(c=>`<tr><td>${escape(c.profiles?.full_name||'Livreur')}</td><td>${euros(c.expected_cash)}</td><td>${euros(c.actual_cash)}</td><td>${euros(c.variance)}</td><td>${escape(c.driver_note||'—')}</td><td><button class="text-btn" data-review="${escape(c.id)}" data-approved="true">Valider</button> <button class="text-btn admin-cancel" data-review="${escape(c.id)}" data-approved="false">Renvoyer</button></td></tr>`).join(''):'<tr><td colspan="6">Aucune clôture en attente.</td></tr>';
  }
  async function refresh() {
    document.getElementById('refreshAdmin').disabled=true;
    try { await Promise.all([loadOrders(),loadProducts(),loadDrivers(),loadTours(),loadCentralStock(),loadClosures()]); alertBox.hidden=true; }
    catch(error) { console.error(error); say('Certaines données n’ont pas pu être chargées. Recharge ou vérifie la configuration Supabase.',true); }
    finally { document.getElementById('refreshAdmin').disabled=false; }
  }
  document.getElementById('refreshAdmin').addEventListener('click',refresh);
  document.getElementById('productForm').addEventListener('submit',async event=>{
    event.preventDefault(); const form=event.currentTarget; const values=Object.fromEntries(new FormData(form));
    const {error}=await db.from('products').insert({name:values.name.trim(),unit:values.unit.trim(),default_price:Math.round((Number(values.default_price)||0)*100)});
    if(error) return say(error.code==='23505'?'Ce produit et cette unité existent déjà.':'Produit non ajouté. Vérifie les champs et les droits Supabase.',true);
    form.reset(); form.elements.default_price.value='0'; say('Produit ajouté au catalogue.'); await loadProducts();
  });
  document.getElementById('addOrderLine').addEventListener('click',addOrderLine);
  document.getElementById('assignDriver').addEventListener('change',refreshTourOptions);
  document.getElementById('orderLines').addEventListener('change',event=>{
    const line=event.target.closest('.order-line'); if(!line)return;
    if(event.target.matches('[name="product_id"]'))line.querySelector('[name="unit_price"]').value=event.target.selectedOptions[0]?.dataset.price||'0';
    updateOrderTotal();
  });
  document.getElementById('orderLines').addEventListener('input',updateOrderTotal);
  document.getElementById('orderLines').addEventListener('click',event=>{
    if(!event.target.matches('.remove-line'))return;event.target.closest('.order-line').remove();updateOrderTotal();
  });
  function updateOrderTotal(){
    const total=[...document.querySelectorAll('.order-line')].reduce((sum,line)=>sum+(Number(line.querySelector('[name="quantity"]').value)||0)*(Number(line.querySelector('[name="unit_price"]').value)||0),0);
    document.getElementById('orderTotal').value=total.toFixed(2);
  }
  document.getElementById('orderForm').addEventListener('submit',async event=>{
    event.preventDefault(); const form=event.currentTarget; const v=Object.fromEntries(new FormData(form));
    const items=[...document.querySelectorAll('.order-line')].map(line=>({product_id:line.querySelector('[name="product_id"]').value,quantity:Number(line.querySelector('[name="quantity"]').value),unit_price:Number(line.querySelector('[name="unit_price"]').value)}));
    if(!items.length)return say('Ajoute au moins un article à la commande.',true);
    const {error}=await db.rpc('create_order_with_items',{p_customer_name:'Sans nom',p_address:v.address.trim(),p_instructions:v.instructions.trim(),p_expected_total:Number(v.expected_total),p_items:items});
    if(error){console.error(error);return say('Commande non créée : vérifie que la migration des fonctions métier est installée et que les champs sont valides.',true);}
    form.reset();document.getElementById('orderLines').replaceChildren();document.getElementById('orderTotal').value='0';say('Commande et articles enregistrés dans Supabase.');await Promise.all([loadOrders(),loadClosures()]);
  });
  document.getElementById('tourForm').addEventListener('submit',async event=>{
    event.preventDefault();const driverId=new FormData(event.currentTarget).get('driver_id');
    const {error}=await db.rpc('create_tour',{p_driver_id:driverId});
    if(error)return say('Tournée non créée : vérifie que la migration des fonctions métier est installée.',true);
    say('Tournée créée.');await loadTours();
  });
  document.getElementById('assignForm').addEventListener('submit',async event=>{
    event.preventDefault();const v=Object.fromEntries(new FormData(event.currentTarget));
    const {error}=await db.rpc('assign_order',{p_order_id:v.order_id,p_driver_id:v.driver_id,p_tour_id:v.tour_id});
    if(error){console.error(error);const msg=error.message?.includes('insufficient_driver_stock')?'Stock disponible insuffisant pour cette affectation.':'Affectation refusée : vérifie la tournée, les articles, le stock et la migration RPC.';return say(msg,true);}
    say('Commande affectée et stock réservé.');await Promise.all([loadOrders(),loadTours(),loadCentralStock()]);
  });
  const stockOperation=document.getElementById('stockOperation');
  const stockDriverField=document.getElementById('stockDriverField');
  function updateStockForm(){
    const needsDriver=stockOperation.value!=='receive_central_stock';
    stockDriverField.hidden=!needsDriver;
    stockDriverField.style.display=needsDriver?'':'none';
    document.getElementById('stockDriver').required=needsDriver;
  }
  stockOperation.addEventListener('change',updateStockForm);
  updateStockForm();
  document.getElementById('stockForm').addEventListener('submit',async event=>{
    event.preventDefault();const v=Object.fromEntries(new FormData(event.currentTarget));
    const args={p_product_id:v.product_id,p_quantity:Number(v.quantity),p_note:v.note||''};
    if(v.operation!=='receive_central_stock')args.p_driver_id=v.driver_id;
    const {error}=await db.rpc(v.operation,args);
    if(error){console.error(error);return say('Mouvement refusé : quantité, stock disponible ou migration RPC à vérifier.',true);}
    say(v.operation==='receive_central_stock'?'Quantité ajoutée à la réserve générale.':v.operation==='restock_driver'?'Stock transféré au livreur.':'Stock retourné à la réserve générale.');event.currentTarget.elements.quantity.value='';event.currentTarget.elements.note.value='';await loadCentralStock();
  });
  document.getElementById('closuresTable').addEventListener('click',async event=>{
    const button=event.target.closest('[data-review]');if(!button)return;
    const approved=button.dataset.approved==='true';const note=prompt(approved?'Commentaire de validation (facultatif)':'Motif du retour demandé :','')||'';
    const {error}=await db.rpc('review_tour_closure',{p_closure_id:button.dataset.review,p_approved:approved,p_note:note});
    if(error)return say('La clôture n’a pas pu être traitée. Vérifie qu’elle est encore en attente.',true);
    say(approved?'Clôture validée.':'Clôture renvoyée au livreur.');await loadClosures();
  });
  document.getElementById('ordersTable').addEventListener('click',async event=>{
    const button=event.target.closest('[data-id]'); if(!button) return;
    const id=button.dataset.id; if(!confirm('Annuler cette commande ? Elle restera dans l’historique.')) return;
    const note=prompt('Motif de l’annulation (facultatif) :','')||'';
    const {error}=await db.rpc('cancel_order',{p_order_id:id,p_note:note});
    if(error) return say('La commande n’a pas pu être annulée.',true);
    say('Commande annulée.'); await loadOrders();
  });
  function statusLabel(status){return ({pending:'À attribuer',assigned:'Attribuée',in_delivery:'En livraison',delivered:'Livrée',not_delivered:'Non livrée',cancelled:'Annulée'})[status]||status;}
  await refresh();
  db.channel('tourneo-admin-live').on('postgres_changes',{event:'*',schema:'public',table:'orders'},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'products'},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'stock_balances'},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'tours'},refresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'tour_closures'},refresh).subscribe();
});
>>>>>>> 2885a58 (fix: remove customer name from admin orders)
