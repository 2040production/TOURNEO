/* Notifications for the current signed-in account. */
(()=>{
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const icon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 20a2 2 0 0 0 4 0"/></svg>';
  window.mountAccountBell=({host,key,load,navigate})=>{
    if(!host||host.querySelector('.account-bell'))return;
    const root=document.createElement('div');root.className='account-bell';
    root.innerHTML=`<button type="button" class="account-bell-toggle" aria-label="Notifications" aria-expanded="false">${icon}<span class="account-bell-count" hidden></span></button><section class="account-bell-panel" aria-label="Notifications" hidden><header><strong>Notifications</strong><button type="button" data-read>Tout marquer lu</button></header><div class="account-bell-list"></div><p class="account-bell-status" role="status"></p></section>`;
    host.append(root);
    const toggle=root.querySelector('button'),panel=root.querySelector('section'),list=root.querySelector('.account-bell-list'),badge=root.querySelector('.account-bell-count'),status=root.querySelector('p');
    const storage='account-bell-read:'+key;let read=new Set(),rows=[],busy=false;
    try{read=new Set(JSON.parse(localStorage.getItem(storage)||'[]'));}catch{}
    const save=()=>{try{localStorage.setItem(storage,JSON.stringify([...read].slice(-1500)));}catch{}};
    function render(){
      const unread=rows.filter(r=>!read.has(r.id)).length;badge.hidden=!unread;badge.textContent=unread>99?'99+':String(unread);toggle.setAttribute('aria-label',`Notifications, ${unread} non lues`);
      root.querySelector('[data-read]').disabled=!unread;
      list.innerHTML=rows.map(r=>`<button type="button" data-notice="${esc(r.id)}" class="${read.has(r.id)?'is-read':''}"><i></i><span><strong>${esc(r.title)}</strong><small>${esc(r.body||'')}</small>${r.date?`<time>${esc(new Date(r.date).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'}))}</time>`:''}</span></button>`).join('');
      status.textContent=rows.length?'':'Aucune notification pour le moment.';
    }
    async function refresh(){if(busy||!root.isConnected)return;busy=true;try{const result=await load();if(result!==null&&root.isConnected){rows=result||[];render();}}catch{status.textContent='Notifications momentanément indisponibles.';}finally{busy=false;}}
    function open(value){panel.hidden=!value;toggle.setAttribute('aria-expanded',String(value));if(value)void refresh();}
    toggle.onclick=()=>open(panel.hidden);
    root.querySelector('[data-read]').onclick=()=>{rows.forEach(r=>read.add(r.id));save();render();};
    list.onclick=e=>{const b=e.target.closest('[data-notice]');if(!b)return;const r=rows.find(x=>x.id===b.dataset.notice);if(!r)return;read.add(r.id);save();render();open(false);navigate(r);};
    const click=e=>{if(!root.contains(e.target)&&!panel.hidden)open(false);};
    const keydown=e=>{if(e.key==='Escape'&&!panel.hidden){open(false);toggle.focus();}};
    const update=()=>void refresh(),visible=()=>{if(!document.hidden)update();};
    document.addEventListener('click',click);document.addEventListener('keydown',keydown);
    window.addEventListener('account-bell:refresh',update);document.addEventListener('visibilitychange',visible);
    const timer=setInterval(()=>{
      if(!root.isConnected){clearInterval(timer);document.removeEventListener('click',click);document.removeEventListener('keydown',keydown);window.removeEventListener('account-bell:refresh',update);document.removeEventListener('visibilitychange',visible);return;}
      visible();
    },60000);queueMicrotask(update);
  };
  window.accountBellRefresh=()=>window.dispatchEvent(new Event('account-bell:refresh'));
})();
