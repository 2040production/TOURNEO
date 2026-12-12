import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    if (body?.action !== "cleanup_expired") return reply({ error: "action_not_allowed" }, 400);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
    let removed = 0;
    while (true) {
      const { data: chats, error } = await db.from("internal_chats").select("id").eq("status", "closed").lt("closed_at", new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()).order("closed_at").limit(100);
      if (error) throw error;
      if (!chats?.length) break;
      const paths = [];
      for (const chat of chats) {
        const { data: objects, error: listError } = await db.storage.from("internal-chat-attachments").list(chat.id);
        if (listError) throw listError;
        for (const object of objects || []) paths.push(`${chat.id}/${object.name}`);
      }
      if (paths.length) {
        const { error: removeError } = await db.storage.from("internal-chat-attachments").remove(paths);
        if (removeError) throw removeError;
      }
      const { error: deleteError } = await db.from("internal_chats").delete().in("id", chats.map((chat) => chat.id));
      if (deleteError) throw deleteError;
      removed += chats.length;
    }
    return reply({ success: true, removed });
  } catch (error) {
    console.error("TOURNEO internal chat retention failed:", error);
    return reply({ error: "cleanup_failed" }, 500);
  }
});
