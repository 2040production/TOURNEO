// Delay opening a socket until navigation settles. Supabase handles transient reconnects.
window.tourneoRealtime = function (client, configure, onState = () => {}) {
  let channel=null, timer=null, stopped=false, generation=0, attempt=0;
  const clear=()=>{if(timer!==null){clearTimeout(timer);timer=null;}};
  function schedule(delay=1500){
    if(stopped||timer!==null||document.visibilityState==='hidden'||navigator.onLine===false)return;
    timer=setTimeout(()=>{timer=null;void connect();},delay);
  }
  async function connect(){
    if(stopped||channel||document.visibilityState==='hidden'||navigator.onLine===false)return;
    const current=configure('tourneo-live-'+(++generation)+'-'+Math.random().toString(36).slice(2));
    channel=current;
    current.subscribe(status=>{
      if(stopped||channel!==current)return;
      if(status==='SUBSCRIBED'){attempt=0;onState(true);return;}
      if(status==='CHANNEL_ERROR'||status==='TIMED_OUT'){onState(false);return;}
      if(status==='CLOSED'){
        channel=null;onState(false);
        schedule(Math.min(30000,2000*2**Math.min(attempt++,4)));
      }
    });
  }
  function pause(){
    stopped=true;clear();
    const old=channel;channel=null;
    if(old)void client.removeChannel(old).catch(()=>{});
  }
  function resume(){stopped=false;schedule();}
  window.addEventListener('pagehide',pause);
  window.addEventListener('pageshow',e=>{if(e.persisted)resume();});
  window.addEventListener('online',()=>{if(!channel)schedule(500);});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&!channel)schedule(500);});
  schedule();
  return pause;
};
