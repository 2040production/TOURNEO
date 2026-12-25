document.addEventListener('DOMContentLoaded',async()=>{
 const db=window.tourneoSupabase,form=document.getElementById('assignForm'),collab=document.querySelector('[data-collab-view="orders"]');
 const base=form||collab||document.getElementById('driverOrders');
 if(!base||!db)return;
 const root=document.createElement('section');
 root.className='partner-panel';
 if(form)form.after(root);else if(collab)base.prepend(root);else base.closest('section').prepend(root);
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
 const money=n=>new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format(n/100);
 const $=s=>root.querySelector(s),button=(label,key)=>'<button type="button" class="secondary-btn" data-do="'+key+'">'+label+'</button>';
 root.innerHTML='<div class="partner-head"><h3>Missions collaborateur</h3>'+button('Actualiser','refresh')+'</div><p role="status" aria-live="polite"></p><div data-config></div><div data-list></div>';
 const note=(msg,bad=false)=>{const el=$('[role=status]');el.textContent=msg;el.dataset.bad=String(bad);if(msg)el.scrollIntoView({block:'nearest'})};
 const check=r=>{if(r.error)throw r.error;return r.data};
 let busy=false,board,loadId,loadKey;
 const rpc=async(name,args={})=>check(await db.rpc('partner_'+name,args));
 const stock=id=>board.stock.filter(x=>!id||x.partner===id).map(x=>'<p><b>'+esc(x.name)+'</b><br>'+esc(x.available)+' '+esc(x.unit)+' disponibles · '+esc(x.reserved)+' réservés · '+esc(x.physical)+' en main</p>').join('')||'<p>Aucun stock confié.</p>';
 function showStock(){
  const id=$('#partner-person').value;
  $('[data-stock-partner]').innerHTML=id?stock(id):'';
  $('[data-rule]').textContent=$('#partner-mode').value==='trusted'?'Réservation immédiate. Dette égale au total à la vente confirmée.':'Aucun mouvement de stock, de dette ou de caisse.';
 }
 async function setup(){
  if(!form)return;
  const [profiles,products]=await Promise.all([db.from('profiles').select('id,full_name,role').eq('active',true).in('role',['collaborator','driver']).order('full_name'),db.from('products').select('id,name,unit').eq('active',true).order('name')]);
  const options=role=>check(profiles).filter(x=>x.role===role).map(x=>'<option value="'+esc(x.id)+'">'+esc(x.full_name)+'</option>').join('');
  const target=document.createElement('label');
  target.innerHTML='Destination<select id="partner-target"><option value="tour">Tournée livreur</option><option value="partner">Collaborateur</option></select>';
  const driver=document.getElementById('assignDriver').closest('label'),tour=document.getElementById('assignTour').closest('label'),submit=form.querySelector('button[type=submit]');
  driver.before(target);
  $('[data-config]').innerHTML='<div class="admin-form" hidden><label>Collaborateur<select id="partner-person"><option value="">Choisir</option>'+options('collaborator')+'</select></label>'+
   '<label>Marchandises<select id="partner-mode"><option value="own">Stock personnel · hors suivi</option><option value="trusted">Stock confié</option></select></label><p data-rule></p>'+
   '<label>Livraison<select id="partner-driver"><option value="">Par le collaborateur</option>'+options('driver')+'</select></label><small>Mission distincte des tournées. Aucun encaissement livreur automatique.</small>'+
   button('Attribuer la commande','assign')+'<details><summary>Stock confié et réassort</summary><div data-stock-partner></div><label>Produit<select id="partner-product">'+check(products).map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+' · '+esc(p.unit)+'</option>').join('')+'</select></label><label>Quantité<input type="number" step="0.001" min="0.001" inputmode="decimal" id="partner-qty"></label>'+button('Transférer sans dette','load')+'</details></div>';
  const toggle=()=>{
   const active=target.querySelector('select').value==='partner';
   for(const node of [driver,tour,submit])node.hidden=active;
   $('[data-config] .admin-form').hidden=!active;
  };
  form.addEventListener('submit',ev=>{if(target.querySelector('select').value==='partner'){ev.preventDefault();ev.stopImmediatePropagation()}},true);
  target.onchange=toggle;toggle();
  $('#partner-person').onchange=showStock;$('#partner-mode').onchange=showStock;
 }
 const status={assigned:'À accepter',accepted:'Acceptée',reported:'Remise signalée'};
 async function refresh(){
  board=await rpc('board');
  if(form&&!$('#partner-person'))await setup();
  if(form)showStock();
  if(collab){
   const section=document.querySelector('[data-collab-view="stock"]');
   let block=document.getElementById('partner-owned');
   if(section&&!block){block=document.createElement('div');block.id='partner-owned';section.prepend(block)}
   if(block)block.innerHTML='<h3>Stock confié</h3>'+stock();
  }
  $('[data-list]').innerHTML=board.jobs.map(j=>{
   const controls=form?(j.state==='reported'?button('Confirmer la vente','sell')+button('Renvoyer en livraison','reopen'):button('Retirer l’attribution','remove')):
    !j.mine?'':j.state==='assigned'?button('Accepter','accept')+button('Refuser','reject'):j.state==='accepted'?button('Signaler la livraison','report'):'';
   return '<article data-job="'+esc(j.id)+'"><strong>#'+esc(j.number)+' · '+money(j.amount)+'</strong><p>'+status[j.state]+' · '+(j.mode==='own'?'Stock personnel · sans écriture':'Stock confié · dette à la vente')+'</p><p>'+esc(j.partner)+' · Livraison par '+esc(j.courier)+'</p><p>'+esc(j.address)+'</p><ul>'+j.items.map(x=>'<li>'+esc(x.name)+' · '+esc(x.qty)+' '+esc(x.unit)+'</li>').join('')+'</ul>'+controls+'</article>';
  }).join('')||'<small>Aucune mission en cours.</small>';
 }
 const errors={insufficient_partner_stock:'Stock confié disponible insuffisant.',insufficient_central_stock:'Stock central disponible insuffisant.',order_not_available:'Commande déjà affectée ou indisponible.',order_on_hold:'Commande en pause.',invalid_transition:'État modifié. Actualisez les missions.',order_changed:'Commande modifiée. Vérifiez la vente avant confirmation.'};
 async function act(b){
  if(busy)return;
  busy=true;if(b)b.disabled=true;
  let done=false;
  try{
   const action=b?.dataset.do||'refresh',partner=$('#partner-person')?.value;
   if(['assign','load'].includes(action)&&!partner)return note('Choisissez un collaborateur.',true);
   if(action==='load'){
    const qty=$('#partner-qty'),product=$('#partner-product');
    if(!product.value||!qty.value||!qty.checkValidity())return note('Vérifiez le produit et la quantité.',true);
    if(!confirm('Transférer '+qty.value+' de '+product.selectedOptions[0].text+' à '+$('#partner-person').selectedOptions[0].text+' sans créer de dette ?'))return;
    const key=[partner,product.value,qty.value].join('/');
    if(loadKey!==key){loadId=crypto.randomUUID();loadKey=key}
    await rpc('load',{p_id:loadId,p_partner:partner,p_product:product.value,p_qty:qty.value});loadKey=null;qty.value='';
   }else if(action==='assign'){
    const order=document.getElementById('assignOrder'),value=order.value,mode=$('#partner-mode').value;
    if(!value||value.startsWith('collaborator:'))return note('Choisissez une commande client disponible.',true);
    if(!confirm(order.selectedOptions[0].text+' → '+$('#partner-person').selectedOptions[0].text+' · '+$('#partner-driver').selectedOptions[0].text+'\n'+$('[data-rule]').textContent))return;
    const cali=value.startsWith('cali29:');
    await rpc('assign',{p_order:cali?null:value,p_cali:cali?value.slice(7):null,p_mode:mode,p_partner:partner,p_driver:$('#partner-driver').value||null});
    order.value='';
   }else if(action!=='refresh'){
    const id=b.closest('[data-job]').dataset.job,j=board.jobs.find(x=>x.id===id);
    const msg=action==='sell'?(j.mode==='own'?'Sans écriture financière.':'Dette de '+money(j.amount)+' pour '+j.partner+'.'):'';
    if(!confirm(b.textContent+' · #'+j.number+' ? '+msg))return;
    await rpc('step',{p_id:id,p_step:action});
   }
   done=action!=='refresh';await refresh();
   note(done?'Opération enregistrée.':'');
  }catch(err){note(done?'Opération enregistrée. Actualisez les missions.':errors[err.message]||'Opération indisponible. Actualisez avant de réessayer.',true)}
  finally{busy=false;if(b)b.disabled=false}
 }
 root.onclick=ev=>{const b=ev.target.closest('button[data-do]');if(b)void act(b)};
 await act();
});
