import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-cali29-token","Access-Control-Allow-Methods":"POST, OPTIONS"};
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers:corsHeaders});
  if (req.method !== "POST") return new Response(JSON.stringify({error:"Méthode non autorisée"}), {status:405,headers:{...corsHeaders,"Content-Type":"application/json"}});
  const expected = Deno.env.get("CALI29_WEBHOOK_TOKEN");
  if (!expected || req.headers.get("x-cali29-token") !== expected) return new Response(JSON.stringify({error:"Non autorisé"}), {status:401,headers:{...corsHeaders,"Content-Type":"application/json"}});
  try {
    const body = await req.json();
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error} = await db.rpc("receive_cali29_order", {p_order:body});
    if (error) throw error;
    return new Response(JSON.stringify({success:true,order:data}), {headers:{...corsHeaders,"Content-Type":"application/json"}});
  } catch (error) {
    console.error("import-cali29-order", error);
    return new Response(JSON.stringify({success:false,error:error instanceof Error?error.message:"Erreur serveur"}), {status:400,headers:{...corsHeaders,"Content-Type":"application/json"}});
  }
});
