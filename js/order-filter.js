(()=>{
  const byId=id=>document.getElementById(id);
  const filter=byId('orderStatusFilter');
  const bar=byId('orderFilterBar');
  const incoming=byId('incomingOrders');
  const labels=Array.from(filter.options,o=>o.text);
  const panels=[...document.querySelectorAll('[data-order-view]')];
  const rows=id=>[...byId(id).querySelectorAll('[data-filter-status]')];
  function update(){
    const view=panels.find(p=>!p.hidden)?.dataset.orderView;
    bar.hidden=!['all','cali29','collaborators'].includes(view);
    if(bar.hidden)return;
    const orders=rows('ordersTable'),cali=rows('caliOrdersTable'),collab=rows('collabRequestsQueue');
    const ids=new Set(orders.map(o=>o.dataset.holdOrder));
    const requests=new Set(orders.map(o=>o.dataset.requestKey).filter(Boolean));
    const extras=[
      ...cali.filter(({dataset:d})=>!ids.has(d.operation)&&!ids.has(d.linked)),
      ...collab.filter(o=>!requests.has(o.dataset.collabRequest))
    ];
    const list=view==='all'?[...orders,...extras]:view==='cali29'?cali:collab;
    const matches=row=>!filter.value||row.dataset.filterStatus===filter.value;
    const counts=new Map();
    for(const row of list){
      const key=row.dataset.filterStatus;
      counts.set(key,(counts.get(key)||0)+1);
    }
    Array.from(filter.options).forEach((opt,i)=>{
      const text=labels[i]+' ('+(opt.value?counts.get(opt.value)||0:list.length)+')';
      if(opt.text!==text)opt.text=text;
    });
    const count=list.filter(matches).length;
    const message=count?count+' sur '+list.length+' commandes chargées':'Aucune commande pour ce filtre';
    if(byId('orderFilterCount').textContent!==message)byId('orderFilterCount').textContent=message;
    for(const row of [...orders,...cali,...collab])row.classList.toggle('filtered-out',!matches(row));
    function syncCards(host,records,key,attr){
      const visible=new Set(records.filter(matches).map(o=>o.dataset[key]));
      for(const card of byId(host).querySelectorAll('button')){
        card.classList.toggle('filtered-out',!visible.has(card.dataset[attr]));
      }
    }
    syncCards('ordersMobileCards',orders,'holdOrder','openOrderTracking');
    syncCards('caliMobileCards',cali,'caliOrderRow','openCaliOrder');
    if(view!=='all')return;
    const cards=new Map([...byId('caliMobileCards').querySelectorAll('button')].map(b=>[b.dataset.openCaliOrder,b]));
    const buttons=[];
    for(const row of extras.filter(matches)){
      const source=cards.get(row.dataset.caliOrderRow)||row.querySelector('summary');
      if(!source)continue;
      const button=document.createElement('button');
      button.type='button';
      button.className='mobile-record-card';
      button.style.display='grid';
      button.innerHTML=source.innerHTML;
      if(row.dataset.caliOrderRow){
        button.setAttribute('aria-haspopup','dialog');
        button.onclick=()=>source.click();
      }else{
        button.onclick=()=>{
          document.querySelector('[data-order-view-target="collaborators"]').click();
          row.open=true;
          source.focus();
          row.scrollIntoView({block:'center'});
        };
      }
      buttons.push(button);
    }
    incoming.replaceChildren(...buttons);
  }
  filter.addEventListener('change',update);
  const observer=new MutationObserver(update);
  for(const panel of panels)observer.observe(panel,{attributes:true,attributeFilter:['hidden']});
  for(const id of ['ordersTable','ordersMobileCards','caliOrdersTable','caliMobileCards','collabRequestsQueue']){
    observer.observe(byId(id),{childList:true});
  }
  update();
})();
