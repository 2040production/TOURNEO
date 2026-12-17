import webpush from "npm:web-push@3.6.7";
import {createClient} from "https://esm.sh/@supabase/supabase-js@2";
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{
  "Content-Type":"application/json","Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Headers":"authorization,apikey,content-type,x-dispatch-secret,x-relay-secret",
  "Access-Control-Allow-Methods":"GET,POST,OPTIONS","Cache-Control":"no-store"}});
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return reply({});
  const publicKey=Deno.env.get("WEB_PUSH_PUBLIC_KEY"),privateKey=Deno.env.get("WEB_PUSH_PRIVATE_KEY");
  if(req.method==="GET")return reply({publicKey:publicKey||""},publicKey?200:503);
  if(req.method!=="POST")return reply({error:"method_not_allowed"},405);
  if(!publicKey||!privateKey)return reply({error:"push_not_configured"},503);
  const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
  try{
    const relaySecret=Deno.env.get("WEB_PUSH_RELAY_SECRET");
    if(relaySecret && req.headers.get("x-relay-secret")===relaySecret){
      const {driver,event}=await req.json();
      if(typeof driver!=="string"||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(driver)||typeof event!=="string"||!/^cali-message:[0-9a-f-]{36}$/i.test(event))return reply({error:"invalid_relay"},400);
      const {error}=await db.rpc("relay_cali_push",{p_driver:driver,p_event:event});
      return error?reply({error:"relay_failed"},500):reply({ok:true});
    }
    const {data:secret,error:secretError}=await db.rpc("web_push_dispatch_secret");
    if(secretError||!secret||req.headers.get("x-dispatch-secret")!==secret)return reply({error:"unauthorized"},401);
    webpush.setVapidDetails(Deno.env.get("WEB_PUSH_SUBJECT")||"mailto:notifications@example.com",publicKey,privateKey);
    const {data:jobs,error}=await db.rpc("claim_web_push");
    if(error)throw error;
    let sent=0,failed=0;
    for(const job of jobs||[]){
      const gone:string[]=[];let retry=false;
      for(const sub of job.subscriptions||[]){
        try{
          await webpush.sendNotification(sub,JSON.stringify({title:job.title,body:job.body,tag:"tourneo-event-"+job.id}),{TTL:3600,timeout:10000});
          sent++;
        }catch(e){
          const status=(e as {statusCode?:number}).statusCode;
          if(status===404||status===410||status===400)gone.push(sub.endpoint);
          else {retry=true;failed++;}
        }
      }
      const {error:finishError}=await db.rpc("finish_web_push",{p_id:job.id,p_retry:retry,p_gone:gone});
      if(finishError)console.error("push_finish_failed",job.id);
    }
    return reply({sent,failed});
  }catch(e){console.error("push_dispatch_failed",String(e));return reply({error:"dispatch_failed"},500);}
});

