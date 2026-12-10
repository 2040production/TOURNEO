import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const url = Deno.env.get("SUPABASE_URL"), anon = Deno.env.get("SUPABASE_ANON_KEY"), service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return json({ error: "server_not_configured" }, 500);
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
  const caller = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await caller.auth.getUser();
  if (authError || !authData.user) return json({ error: "unauthorized" }, 401);
  const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const driverId = String(body.driver_id ?? ""), shopId = String(body.shop_id ?? ""), action = String(body.action ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(driverId) || !/^[0-9a-f-]{36}$/i.test(shopId)) return json({ error: "invalid_driver_or_shop" }, 400);
  const { data: actor, error: actorError } = await db.from("shop_members").select("id")
    .eq("shop_id", shopId).eq("user_id", authData.user.id).eq("is_active", true).in("role", ["owner", "admin", "manager"]).maybeSingle();
  if (actorError) return json({ error: "admin_membership_check_failed" }, 500);
  if (!actor) return json({ error: "admin_required" }, 403);
  const { data: membership, error: targetError } = await db.from("shop_members").select("id,is_active,role")
    .eq("shop_id", shopId).eq("user_id", driverId).eq("role", "driver").maybeSingle();
  if (targetError) return json({ error: "driver_lookup_failed" }, 500);
  if (!membership) return json({ error: "driver_not_found" }, 404);

  if (action === "update_name") {
    const fullName = String(body.full_name ?? "").trim().replace(/\s+/g, " ");
    if (!fullName || fullName.length > 80) return json({ error: "invalid_name" }, 400);
    const [firstName, ...lastParts] = fullName.split(" ");
    const { error } = await db.from("profiles").update({ first_name: firstName, last_name: lastParts.join(" "), updated_at: new Date().toISOString() }).eq("id", driverId);
    if (error) return json({ error: "update_failed", detail: error.message }, 500);
  } else if (action === "reset_password") {
    const password = String(body.password ?? "");
    if (password.length < 10 || password.length > 72) return json({ error: "invalid_password" }, 400);
    const { error } = await db.auth.admin.updateUserById(driverId, { password });
    if (error) return json({ error: "password_reset_failed" }, 400);
  } else if (action === "set_active") {
    if (typeof body.active !== "boolean") return json({ error: "invalid_active_value" }, 400);
    const { error } = await db.from("shop_members").update({ is_active: body.active }).eq("id", membership.id);
    if (error) return json({ error: "status_update_failed", detail: error.message }, 500);
  } else return json({ error: "unknown_action" }, 400);

  return json({ success: true, driver_id: driverId, shop_id: shopId, action });
});
