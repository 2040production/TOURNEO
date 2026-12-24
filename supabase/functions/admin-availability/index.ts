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
    let body:Record<string,unknown>={action:'list'};
    if(input.action==='set'&&typeof input.sold_out==='boolean'){
      const {data,error}=await caller.from('products').select('name').eq('id',input.id).single();
      if(error||!data)return reply({error:'product'},400);
      body={action:'set',name:data.name,sold_out:input.sold_out};
    }else if(input.action!=='list')return reply({error:'action'},400);
    const target=new URL('/functions/v1/tourneo-availability',endpoint);
    if(target.origin!=='https://vexntpftkynijqssqwro.supabase.co')return reply({error:'configuration'},503);
    const res=await fetch(target,{method:'POST',headers:{apikey:apiKey,'x-tourneo-sync-token':token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!res.ok)return reply({error:'unavailable'},res.status);
    return reply(await res.json());
  }catch{return reply({error:'unavailable'},503)}
});
