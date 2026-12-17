(() => {
  const euros = n => Number(n||0).toLocaleString('fr-FR',{style:'currency',currency:'EUR'});
  const normalize = s => String(s||'').trim();
  async function copyText(text) {
    if(navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return; } catch (_) {}
    }
    const field=document.createElement('textarea');
    field.value=text; field.setAttribute('readonly',''); field.style.cssText='position:fixed;left:-9999px;top:0';
    const dialog=document.querySelector('#tourTrackingDialog[open]');
    (dialog||document.body).append(field); field.select();
    const ok=document.execCommand('copy'); field.remove();
    if(!ok) throw new Error('Copie indisponible sur cet appareil.');
  }
  function recap(dialog) {
    const title=normalize(dialog.querySelector('#tourTrackingTitle')?.textContent);
    const cards=[...dialog.querySelectorAll('.tour-order-card')];
    const lines=['TOURNEO — '+title];
    cards.forEach((card,i)=>{
      const heading=normalize(card.querySelector('header strong')?.textContent);
      const status=normalize(card.querySelector('.order-status')?.textContent);
      const address=normalize(card.querySelector('.tour-order-address strong')?.textContent);
      const amount=normalize(card.querySelector('.tour-order-total')?.textContent);
      const items=[...card.querySelectorAll('.tour-order-items li')].map(li=>normalize(li.textContent)).join(', ');
      lines.push('',(i+1)+'. '+heading+' · '+status);
      if(address) lines.push('Adresse : '+address);
      if(items) lines.push('Articles : '+items);
      if(amount) lines.push('Montant : '+amount);
    });
    const total=cards.reduce((sum,c)=>sum+Number(normalize(c.querySelector('.tour-order-total')?.textContent).replace(/[^\d,.-]/g,'').replace(',','.')||0),0);
    lines.push('','Commandes : '+cards.length,'Total prévu : '+euros(total));
    return lines.join('\n');
  }
  document.addEventListener('DOMContentLoaded',()=>{
    const dialog=document.getElementById('tourTrackingDialog');
    const head=dialog?.querySelector('.tour-tracking-dialog-head');
    if(!head) return;
    const button=document.createElement('button'); button.type='button'; button.className='secondary-btn'; button.textContent='Copier le récap';
    const feedback=document.createElement('span'); feedback.setAttribute('role','status'); feedback.style.cssText='font-size:.85rem;color:#c5d5ef';
    head.append(button,feedback);
    button.addEventListener('click',async()=>{
      try { await copyText(recap(dialog)); feedback.textContent='Récapitulatif copié.'; }
      catch(e) { feedback.textContent=e.message; }
      clearTimeout(button._timer); button._timer=setTimeout(()=>feedback.textContent='',3500);
    });
  });
})();
