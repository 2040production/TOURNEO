import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
Deno.serve(async(req)=>{
  if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
  if(req.method!=="POST")return json({error:"method_not_allowed"},405);
  const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!anon||!service)return json({error:"server_not_configured"},500);
  const auth=req.headers.get("Authorization");if(!auth?.startsWith("Bearer "))return json({error:"unauthorized"},401);
  const caller=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:ud,error:ue}=await caller.auth.getUser();if(ue||!ud.user)return json({error:"unauthorized"},401);
  const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:ap,error:pe}=await admin.from("profiles").select("role,active").eq("id",ud.user.id).maybeSingle();
  if(pe)return json({error:"profile_check_failed"},500);if(!ap?.active||ap.role!=="admin")return json({error:"admin_required"},403);
  let body:any;try{body=await req.json()}catch{return json({error:"invalid_json"},400)}
  const id=String(body.driver_id||"");if(!/^[0-9a-f-]{36}$/i.test(id))return json({error:"invalid_driver"},400);
  const {data:driver,error:de}=await admin.from("profiles").select("id,role").eq("id",id).maybeSingle();if(de)return json({error:"driver_lookup_failed"},500);if(!driver||driver.role!=="driver")return json({error:"driver_not_found"},404);
  if(body.action==="update_name"){
    const name=String(body.full_name||"").trim();if(!name||name.length>80)return json({error:"invalid_name"},400);
    const {error}=await admin.from("profiles").update({full_name:name,updated_at:new Date().toISOString()}).eq("id",id);if(error)return json({error:"update_failed"},500);
  }else if(body.action==="reset_password"){
    const password=String(body.password||"");if(password.length<10||password.length>72)return json({error:"invalid_password"},400);
    const {error}=await admin.auth.admin.updateUserById(id,{password});if(error)return json({error:"password_reset_failed"},400);
  }else if(body.action==="set_active"){
    if(typeof body.active!=="boolean")return json({error:"invalid_active_value"},400);
    const {error}=await admin.from("profiles").update({active:body.active,updated_at:new Date().toISOString()}).eq("id",id);if(error)return json({error:"status_update_failed"},500);
  }else return json({error:"unknown_action"},400);
  await admin.from("audit_log").insert({actor_id:ud.user.id,action:`driver_${body.action}`,entity_type:"profile",entity_id:id,new_data:{action:body.action,active:body.active??undefined}});
  return json({success:true});
});
