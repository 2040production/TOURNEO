(()=>{
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
 let dialog=null,order=null,timer=null,revision=0;
 async function refresh(){
  const id=order,rev=++revision,db=window.tourneoSupabase;if(!id||!dialog?.open)return;
  const {data,error}=await db.rpc('read_collaborator_order_chat',{p_order:id});
  if(rev!==revision||!dialog?.open)return;
  const list=dialog.querySelector('.collab-chat-list'),form=dialog.querySelector('form'),status=dialog.querySelector('[role=status]');
  if(error){status.textContent='Discussion indisponible.';form.hidden=true;return;}
  form.hidden=!data.open;
  const nearBottom=list.scrollHeight-list.scrollTop-list.clientHeight<50;
  const html=(data.messages||[]).map(m=>'<article><strong>'+esc(m.sender_name)+'</strong><small>'+esc(new Date(m.created_at).toLocaleString('fr-FR'))+'</small><p>'+esc(m.body)+'</p></article>').join('')||'<p>Aucun message pour le moment.</p>';
  if(list.innerHTML!==html){list.innerHTML=html;if(nearBottom)list.scrollTop=list.scrollHeight;}
  if(!data.open)status.textContent='Discussion clôturée.';
 }
 window.openCollaboratorOrderChat=async(id,label)=>{
  if(!dialog){
   dialog=document.createElement('dialog');dialog.className='collab-confirm collab-order-chat';
   dialog.innerHTML='<header><h3></h3><button type="button" class="secondary-btn" data-close aria-label="Fermer">×</button></header><div class="collab-chat-list"></div><p role="status"></p><form><textarea maxlength="500" required placeholder="Écrire au livreur ou au collaborateur…"></textarea><button class="primary-btn">Envoyer</button></form>';
   document.body.append(dialog);dialog.querySelector('[data-close]').onclick=()=>dialog.close();
   dialog.onclose=()=>{order=null;++revision;clearInterval(timer);};
   dialog.querySelector('form').onsubmit=async e=>{
    e.preventDefault();const form=e.currentTarget,field=form.querySelector('textarea'),button=form.querySelector('button'),status=dialog.querySelector('[role=status]');
    if(!field.value.trim()||!order)return;button.disabled=true;
    try{const {error}=await window.tourneoSupabase.rpc('send_collaborator_order_message',{p_order:order,p_body:field.value});if(error)throw error;
     field.value='';status.textContent='Message envoyé.';await refresh();
    }catch{status.textContent='Envoi impossible. Vérifie que la discussion est ouverte.';}finally{button.disabled=false;}
   };
  }
  order=id;dialog.querySelector('h3').textContent=label||'Discussion de commande';
  dialog.querySelector('.collab-chat-list').innerHTML='Chargement…';dialog.querySelector('textarea').value='';dialog.querySelector('[role=status]').textContent='';
  dialog.showModal();clearInterval(timer);timer=setInterval(()=>{if(!document.hidden)void refresh();},15000);await refresh();
 };
})();
