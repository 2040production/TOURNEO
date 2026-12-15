import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
  if(req.method!=="POST")return reply({error:"method_not_allowed"},405);
  const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const authorization=req.headers.get("Authorization");
  if(!authorization?.startsWith("Bearer "))return reply({error:"unauthorized"},401);
  const caller=createClient(url,anon,{global:{headers:{Authorization:authorization}},auth:{persistSession:false}});
  const {data:session,error:authError}=await caller.auth.getUser();
  if(authError||!session.user)return reply({error:"unauthorized"},401);
  const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:profile,error:profileError}=await db.from("profiles").select("role,active").eq("id",session.user.id).maybeSingle();
  if(profileError||!profile?.active||profile.role!=="admin")return reply({error:"admin_required"},403);
  let body:Record<string,unknown>;try{body=await req.json();}catch{return reply({error:"invalid_json"},400);}
  const username=String(body.username||"").trim().toLowerCase(),name=String(body.full_name||"").trim(),password=String(body.password||"");
  if(!/^[a-z0-9._-]{3,30}$/.test(username)||!name||name.length>80||password.length<10||password.length>72)return reply({error:"invalid_fields"},400);
  const {data:created,error}=await db.auth.admin.createUser({email:username+"@drivers.tourneo.invalid",password,email_confirm:true,user_metadata:{full_name:name,username},app_metadata:{role:"collaborator"}});
  if(error||!created.user)return reply({error:"account_creation_failed"},409);
  const {error:insertError}=await db.from("profiles").insert({id:created.user.id,full_name:name,username,role:"collaborator",active:true});
  if(insertError){await db.auth.admin.deleteUser(created.user.id);return reply({error:"profile_creation_failed"},500);}
  return reply({id:created.user.id},201);
});
