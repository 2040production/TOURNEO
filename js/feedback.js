(()=>{
 let timer,active,previous;
 const viewport=window.visualViewport;
 function position(){
   if(!active)return;
   const top=viewport?.offsetTop||0,height=viewport?.height||innerHeight;
   const style=active.style;
   style.setProperty('top','calc('+top+'px + max(10px, env(safe-area-inset-top)))','important');
   style.maxHeight=Math.max(80,height*.38)+'px';
   const focus=document.activeElement;
   if(focus&&focus!==document.body&&!active.contains(focus)){
     const rect=focus.getBoundingClientRect(),box=active.getBoundingClientRect();
     if(rect.bottom>box.top&&rect.top<box.bottom&&rect.right>box.left&&rect.left<box.right)
       style.setProperty('top',Math.max(top+8,top+height-box.height-90)+'px','important');
   }
 }
 function mount(){
   if(!active)return;
   const host=[...document.querySelectorAll('dialog[open]')].at(-1)||document.body;
   if(active.parentElement!==host)host.append(active);
   if(active.showPopover&&!active.matches(':popover-open'))active.showPopover();
   position();
 }
 function hide(container){
   if(!container)return;
   const restore=container.contains(document.activeElement);
   if(container===active){clearTimeout(timer);active=null;}
   if(container.hidePopover&&container.matches(':popover-open'))container.hidePopover();
   container.hidden=true;
   container.replaceChildren();
   document.body.append(container);
   if(restore&&previous?.isConnected)previous.focus({preventScroll:true});
 }
 function show(container,message,isError=false){
   if(!container)return;
   if(active&&active.dataset.state==='error'&&!isError){active.firstChild.textContent+=' · '+message;position();return;}
   if(active)hide(active);
   previous=document.activeElement;
   active=container;
   container.classList.add('admin-alert','floating-feedback');
   if(container.showPopover)container.setAttribute('popover','manual');
   container.classList.toggle('is-error',!!isError);
   container.dataset.state=isError?'error':'success';
   container.removeAttribute('role');
   container.removeAttribute('aria-live');
   const text=document.createElement('span');
   text.className='admin-alert-message';
   text.setAttribute('role',isError?'alert':'status');
   text.setAttribute('aria-atomic','true');
   const close=document.createElement('button');
   close.type='button';close.className='admin-alert-close';
   close.setAttribute('aria-label','Fermer la notification');close.textContent='×';
   close.onclick=()=>hide(container);
   container.replaceChildren(text,close);
   container.hidden=false;
   mount();
   text.textContent=String(message??'');
   container.scrollTop=0;position();
   if(!isError)timer=setTimeout(()=>hide(container),6000);
 }
 new MutationObserver(mount).observe(document.documentElement,{attributes:true,attributeFilter:['open'],subtree:true});
 for(const type of ['scroll','resize'])viewport?.addEventListener(type,position);
 document.addEventListener('focusin',position);
 window.tourneoFeedback={show,hide};
})();
