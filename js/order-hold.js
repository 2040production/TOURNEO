(()=>{
 const db=()=>window.tourneoSupabase||(typeof supabaseClient!=='undefined'?supabaseClient:window.supabaseClient);
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
 const tour=()=>!!window.tourneoSupabase;
 let dialog;
 function make(){
  dialog=document.createElement('dialog');dialog.className='order-hold-dialog';
  dialog.innerHTML='<form><button type="button" class="hold-close" aria-label="Fermer">×</button><small>Suivi de commande</small><h2>Mise en attente</h2><p class="hold-description"></p><label>Motif visible par le client et le livreur<textarea name="reason" maxlength="500" rows="3" placeholder="Précise le motif…"></textarea></label><label>Photos de ton appareil (4 maximum)<input name="photos" type="file" accept="image/jpeg,image/png,image/webp" multiple></label><p class="hold-feedback" role="status"></p><footer><button type="button" data-release>Reprendre</button><button type="submit">Mettre en attente</button></footer></form>';
  document.body.append(dialog);dialog.querySelector('.hold-close').onclick=()=>dialog.close();
 }
 async function resize(file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('Choisis uniquement des photos JPG, PNG ou WEBP.');
  const bitmap=await createImageBitmap(file),scale=Math.min(1,1400/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
  return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Photo illisible.')),'image/webp',.78));
 }
 window.openOrderHold=async({order,reference,label})=>{
  if(!dialog)make();
  const client=db(),form=dialog.querySelector('form'),status=dialog.querySelector('.hold-feedback'),release=dialog.querySelector('[data-release]'),submit=form.querySelector('[type=submit]');
  form.reset();status.textContent='';submit.disabled=true;release.disabled=true;
  const ref=reference||('tourneo_'+order);
  dialog.querySelector('.hold-description').textContent='Commande '+label+' · Les réservations restent conservées pendant la pause.';
  if(!dialog.open)dialog.showModal();
  const {data:existing,error:lookup}=await client.from('order_holds').select('active,reason').eq('reference',ref).maybeSingle();
  if(lookup){status.textContent='Impossible de vérifier la mise en attente.';submit.disabled=true;return;}
  form.elements.reason.value=existing?.reason||'';release.disabled=!existing?.active;submit.disabled=false;
  async function save(active){
   submit.disabled=release.disabled=true;status.textContent='Enregistrement…';
   try{
    const files=[...form.elements.photos.files];if(files.length>4)throw Error('Quatre photos maximum.');
    const paths=[];
    for(const file of files){
     const blob=await resize(file),path=ref+'/'+crypto.randomUUID()+'.webp';
     const {error}=await client.storage.from('order-hold-photos').upload(path,blob,{contentType:'image/webp'});if(error)throw error;
     paths.push(path);
    }
    const {error}=await client.rpc('admin_set_order_hold',{p_reference:ref,p_order:order||null,p_active:active,p_reason:form.elements.reason.value.trim(),p_paths:paths});
    if(error)throw error;
    status.textContent=active?'Commande mise en attente.':'Commande reprise.';
    window.dispatchEvent(new CustomEvent('order-hold-updated',{detail:{order,reference:ref,active}}));
    setTimeout(()=>dialog.close(),700);
   }catch(e){status.textContent=e.message||'Enregistrement impossible.';submit.disabled=false;release.disabled=!existing?.active;}
  }
  form.onsubmit=e=>{e.preventDefault();void save(true);};release.onclick=()=>void save(false);
 };
 // Read only holds belonging to the signed-in customer or assigned driver.
 async function decorate(){
  const client=db();if(!client?.auth||document.hidden)return;
  const {data:{session}={}}=await client.auth.getSession();if(!session)return;
  const table=tour()?'order_holds':'customer_order_holds';
  const {data,error}=await client.from(table).select(tour()?'reference,order_id,active,reason':'order_id,active,reason').eq('active',true);
  if(error)return;
  for(const h of data||[]){
   const selector=tour()?(h.order_id?'[data-hold-order="'+h.order_id+'"],[data-open-order-tracking="'+h.order_id+'"],[data-collab-hold-order="'+h.order_id+'"],':'')+'[data-hold-ref="'+CSS.escape(h.reference)+'"]':'.historique-carte[data-order-id="'+h.order_id+'"]';
   document.querySelectorAll(selector).forEach(el=>{
    const host=el.matches('tr')?(el.querySelector('td')||el):el.matches('.historique-carte,.tour-order-card,.collab-record,button')?el:el.parentElement;
    host.dataset.holdReference=h.reference||'';
    let badge=host.querySelector('[data-hold-badge="'+CSS.escape(h.order_id||h.reference)+'"]');
    if(!badge){badge=document.createElement('span');badge.className='order-hold-badge';badge.dataset.holdBadge=h.order_id||h.reference;host.prepend(badge);}
    badge.textContent='En attente'+(h.reason?' · '+h.reason:'');
    if(!host.querySelector('.hold-photo-list'))void showPhotos(client,h.order_id,h.reference,host);
   });
  }
  const active=new Set((data||[]).map(h=>h.order_id||h.reference));
  document.querySelectorAll('[data-hold-badge]').forEach(n=>{if(!active.has(n.dataset.holdBadge)){n.parentElement?.querySelector('.hold-photo-list')?.remove();n.remove();}});
 }
 async function showPhotos(client,id,reference,host){
  const {data,error}=await client.from(tour()?'order_hold_photos':'customer_hold_photos').select('path').eq(tour()?'reference':'order_id',tour()?reference:id);
  if(error||!data?.length||host.querySelector('.hold-photo-list'))return;
  const {data:urls}=await client.storage.from(tour()?'order-hold-photos':'customer-hold-photos').createSignedUrls(data.map(x=>x.path),3600);
  if(!urls?.length)return;
  const list=document.createElement('span');list.className='hold-photo-list';
  for(const item of urls){if(!item.signedUrl)continue;const a=document.createElement('a');a.href=item.signedUrl;a.target='_blank';a.rel='noopener';
   const img=document.createElement('img');img.src=item.signedUrl;img.alt='Photo jointe à la mise en attente';a.append(img);list.append(a);}
  host.append(list);
 }
 window.addEventListener('order-hold-updated',()=>{void decorate();window.accountBellRefresh?.();});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void decorate();});
 setInterval(()=>void decorate(),30000);setTimeout(()=>void decorate(),1500);
})();
