import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const authHeader = req.headers.get("Authorization") || "";
    const caller = createClient(url, anon, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth, error: authError } = await caller.auth.getUser();
    if (authError || !auth.user) return reply({ error: "authentication_required" }, 401);
    const { data: profile, error: profileError } = await caller.from("profiles").select("role,active").eq("id", auth.user.id).maybeSingle();
    if (profileError || !profile?.active || profile.role!=="admin") return reply({ error: "active_team_member_required" }, 403);
    const endpoint = Deno.env.get("CALI29_STATUS_SYNC_URL");
    const token = Deno.env.get("CALI29_STATUS_SYNC_TOKEN");
    const apiKey = Deno.env.get("CALI29_STATUS_SYNC_API_KEY");

    if(!endpoint||!apiKey||!token)return reply({error:'configuration'},503);
    const input=await req.json();

    const target=new URL('/functions/v1/tourneo-revise',endpoint);
    if(target.origin!=='https://vexntpftkynijqssqwro.supabase.co')return reply({error:'configuration'},503);
    const db=createClient(url,service,{auth:{persistSession:false}});
    const call=async(body:unknown)=>fetch(target,{method:'POST',headers:{apikey:apiKey,'x-tourneo-sync-token':token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(input.action==='catalog'){
      const res=await call({action:'catalog'});
      return res.ok?reply(await res.json()):reply({error:'catalog'},503);
    }
    if(!['save','retry'].includes(input.action))return reply({error:'action'},400);
    const {data:job,error}=await db.rpc('stage_received_edit',{p_id:input.id,p_actor:auth.user.id,p_version:input.version,p_patch:input.action==='retry'?null:input.patch});
    if(error)return reply({status:'rejected',code:error.message});
    const res=await call(job);
    if(!res.ok)return reply({status:'pending'});
    const result=await res.json();
    const {error:failed}=await db.rpc('finish_received_edit',{p_ticket:job.ticket,p_result:result});
    if(failed)return reply({status:'pending'});
    return reply({status:result.status,code:result.code});
  }catch{return reply({status:'pending'})}
});
