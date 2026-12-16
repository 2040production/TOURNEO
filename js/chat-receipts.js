(() => {
  const format = new Intl.DateTimeFormat('fr-FR',{hour:'2-digit',minute:'2-digit'});
  const stamp = value => {
    if(!value) return 'Envoyé';
    const d=new Date(value);
    if(Number.isNaN(d.getTime())) return 'Envoyé';
    const today=d.toDateString()===new Date().toDateString();
    return 'Lu à '+(today?'':d.toLocaleDateString('fr-FR')+' à ')+format.format(d);
  };
  window.chatReceipt = (kind,id,time) => id ? '<span class="chat-receipt'+(time?' is-read':'')+'" data-receipt-kind="'+kind+'" data-receipt-id="'+id+'"'+(kind==='cali-bridge'?'':' data-refresh-receipt="true"')+'>'+stamp(time)+'</span>' : '';
  window.chatReceiptTime = value => stamp(value);
  const identityDb=window.tourneoSupabase||(typeof supabaseClient!=='undefined'?supabaseClient:window.supabaseClient);
  if(identityDb?.auth)void identityDb.auth.getSession().then(({data})=>{window.tourneoUserId=data.session?.user?.id;}).catch(()=>{});
  let running=false,queued=false;
  async function refresh(){
    if(running||document.hidden)return;
    const db=window.tourneoSupabase||(typeof supabaseClient!=='undefined'?supabaseClient:window.supabaseClient);
    if(!db?.rpc)return;
    running=true;
    try {
      for(const kind of ['internal','collaborator','cali']){
        const nodes=[...document.querySelectorAll('[data-refresh-receipt][data-receipt-kind="'+kind+'"]')];
        if(!nodes.length)continue;
        const ids=[...new Set(nodes.map(n=>n.dataset.receiptId))];
        const {data,error}=await db.rpc('chat_message_receipts',{p_kind:kind,p_ids:ids});
        if(error)continue;
        const receipts=new Map(); for(const r of data||[])if(!receipts.has(r.message_id))receipts.set(r.message_id,r.read_at);
        nodes.forEach(n=>{const time=receipts.get(n.dataset.receiptId);const label=stamp(time);if(n.textContent!==label)n.textContent=label;n.classList.toggle('is-read',!!time);});
      }
    } finally {running=false;}
  }
  function schedule(){if(queued)return;queued=true;setTimeout(()=>{queued=false;void refresh();},400);}
  new MutationObserver(records=>{
    if(records.some(r=>[...r.addedNodes].some(n=>n.nodeType===1&&(n.matches?.('[data-receipt-kind]')||n.querySelector?.('[data-receipt-kind]')))))schedule();
  }).observe(document.documentElement,{childList:true,subtree:true});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)schedule();});
  setInterval(()=>void refresh(),20000);
})();
