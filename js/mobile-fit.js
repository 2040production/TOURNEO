(()=>{
  for(const body of document.querySelectorAll('#centralStock,#driverDetailPayroll,#driverDetailClosures,#closuresTable,#myPayrollEntries')){
    const table=body.closest('table');
    table.classList.add('stack-records');
    const labels=[...table.querySelectorAll('thead th')].map(th=>th.textContent.trim());
    function label(){
      for(const row of body.rows)for(const cell of row.cells)
        cell.dataset.heading=cell.colSpan>1?'':labels[cell.cellIndex]||'';
    }
    new MutationObserver(label).observe(body,{childList:true});
    label();
  }
})();
(()=>{
 const root=document.getElementById('driverDetail');
 if(!root)return;
 function paginate(list,anchor,selector){
   const more=document.createElement('button');
   more.type='button';more.className='secondary-btn history-more';
   anchor.after(more);
   let count=5;
   function draw(){
     const items=[...list.querySelectorAll(selector)];
     items.forEach((item,index)=>item.classList.toggle('history-later',index>=count));
     more.hidden=count>=items.length;
     more.textContent='Afficher la suite · '+Math.min(count,items.length)+' sur '+items.length;
   }
   more.onclick=()=>{
     const next=list.querySelectorAll(selector)[count];
     count+=5;draw();
     if(next){next.tabIndex=-1;next.focus({preventScroll:true});next.scrollIntoView({block:'nearest'});}
   };
   new MutationObserver(()=>{count=5;draw()}).observe(list,{childList:true});
   draw();
 }
 const cash=root.querySelector('#driverDetailCash');
 paginate(cash,cash,'article');
 for(const body of root.querySelectorAll('#driverDetailPayroll,#driverDetailClosures'))
   paginate(body,body.closest('.admin-table-wrap')||body.closest('table'),'tr');
 const log=root.querySelector('#restockLog');
 new MutationObserver(()=>{
   const list=log.querySelector('p[aria-live]+div');
   if(list)paginate(list,list,'article');
 }).observe(log,{childList:true});
})();
