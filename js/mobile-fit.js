(()=>{
  for(const body of document.querySelectorAll('#centralStock,#driverDetailStock,#driverDetailPayroll,#driverDetailClosures,#closuresTable,#myPayrollEntries')){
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