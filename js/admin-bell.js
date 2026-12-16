document.addEventListener('DOMContentLoaded',()=>{
  const db=window.tourneoSupabase, root=document.getElementById('adminBell');
  if(!db||!root)return;
  const toggle=root.querySelector('button'), panel=root.querySelector('.admin-bell-panel');
  const list=root.querySelector('.admin-bell-list'), count=root.querySelector('.admin-bell-count');
  const mark=root.querySelector('[data-bell-read]'), status=root.querySelector('.admin-bell-status');
  const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  let events=[], orders=[], messages=0, read=new Set(), storageKey='', ready=false, busy=false, failed=false;
  const setOpen=open=>{panel.hidden=!open;toggle.setAttribute('aria-expanded',String(open));if(open)void refresh();};
  const save=()=>{try{localStorage.setItem(storageKey,JSON.stringify([...read].slice(-1000)));}catch{}};
  const all=()=>{
    const rows=[...orders,...events];
    if(messages>0)rows.unshift({id:'messages:'+messages,title:'Messages non lus',body:messages+' message(s) à consulter',target:'chats'});
    return rows;
  };
  function render(){
    const rows=all(), unread=rows.filter(r=>!read.has(r.id));
    count.hidden=!unread.length;count.textContent=unread.length>99?'99+':String(unread.length);
    toggle.setAttribute('aria-label','Notifications, '+unread.length+' non lue(s)');
    mark.disabled=!unread.length;
    status.textContent=failed?'Certaines alertes sont indisponibles.':rows.length?'':'Aucune notification pour le moment.';
    list.innerHTML=rows.map(r=>`<button type="button" class="admin-bell-item ${read.has(r.id)?'is-read':''}" data-bell-id="${escape(r.id)}"><span class="admin-bell-dot" aria-hidden="true"></span><span><strong>${escape(r.title)}</strong><small>${escape(r.body||'')}</small>${r.date?`<time>${escape(new Date(r.date).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'}))}</time>`:''}</span></button>`).join('');
  }
  async function refresh(){
    if(!ready||busy)return;
    busy=true;
    try{
      const {data,error}=await db.from('admin_notifications').select('id,event_type,title,body,created_at').in('event_type',['order_cancelled','order_not_delivered']).order('created_at',{ascending:false}).limit(50);
      const {data:declarations,error:declarationError}=await db.from('collaborator_delivery_declarations')
        .select('order_id,amount_cents,declared_at').eq('status','pending').order('declared_at',{ascending:false}).limit(100);
      failed=!!error||!!declarationError;
      const operational=(data||[]).filter(n=>['order_cancelled','order_not_delivered'].includes(n.event_type)).map(n=>({id:'event:'+n.id,title:n.title,body:n.body,date:n.created_at,target:'orders'}));
      const payments=(declarations||[]).map(d=>({id:'collab-payment:'+d.order_id+':'+d.declared_at,title:'Encaissement collaborateur à valider',body:(Number(d.amount_cents)/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'})+' · Déclaration du livreur',date:d.declared_at,target:'orders',view:'collaborators'}));
      if(!error&&!declarationError)events=[...payments,...operational].sort((a,b)=>new Date(b.date)-new Date(a.date));
    }catch{failed=true;}finally{busy=false;render();}
  }
  document.addEventListener('tourneo:admin-bell-snapshot',e=>{
    if(e.detail.orders)orders=e.detail.orders;
    if(typeof e.detail.messages==='number')messages=e.detail.messages;
    if(ready)render();
  });
  document.addEventListener('tourneo:admin-bell-refresh',()=>void refresh());
  toggle.addEventListener('click',()=>setOpen(panel.hidden));
  document.addEventListener('click',e=>{if(!root.contains(e.target)&&!panel.hidden)setOpen(false);});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.hidden){setOpen(false);toggle.focus();}});
  mark.addEventListener('click',()=>{all().forEach(r=>read.add(r.id));save();render();});
  list.addEventListener('click',e=>{
    const b=e.target.closest('[data-bell-id]');if(!b)return;
    const item=all().find(r=>r.id===b.dataset.bellId);if(!item)return;
    read.add(item.id);save();render();setOpen(false);
    document.querySelector(`[data-tab-target="${item.target}"]`)?.click();
    if(item.view)document.querySelector(`[data-order-view-target="${item.view}"]`)?.click();
    if(item.id.startsWith('collab-payment:'))document.getElementById('collabDeliveryReviews')?.scrollIntoView({block:'center',behavior:'smooth'});
  });
  (async()=>{
    try{
      const {data}=await db.auth.getSession();const user=data.session?.user;if(!user)return;
      const {data:profile,error}=await db.from('profiles').select('role,active').eq('id',user.id).maybeSingle();
      if(error||profile?.role!=='admin'||!profile.active)return;
      storageKey='tourneo-admin-bell-read:'+user.id;
      try{read=new Set(JSON.parse(localStorage.getItem(storageKey)||'[]'));}catch{}
      ready=true;root.hidden=false;await refresh();
      setInterval(()=>{if(document.visibilityState==='visible')void refresh();},60000);
    }catch{status.textContent='Notifications indisponibles.';}
  })();
});
