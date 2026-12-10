import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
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
  const username = String(body.username ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  const fullName = String(body.full_name ?? "").trim().replace(/\s+/g, " ");
  const shopId = String(body.shop_id ?? "");
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) return json({ error: "invalid_username" }, 400);
  if (password.length < 10 || password.length > 72) return json({ error: "invalid_password" }, 400);
  if (!fullName || fullName.length > 80) return json({ error: "invalid_name" }, 400);
  if (!/^[0-9a-f-]{36}$/i.test(shopId)) return json({ error: "invalid_shop" }, 400);

  const { data: adminMembership, error: membershipError } = await db.from("shop_members")
    .select("id").eq("shop_id", shopId).eq("user_id", authData.user.id).eq("is_active", true)
    .in("role", ["owner", "admin", "manager"]).maybeSingle();
  if (membershipError) return json({ error: "membership_check_failed" }, 500);
  if (!adminMembership) return json({ error: "admin_required" }, 403);

  const { data: duplicate, error: duplicateError } = await db.from("profiles").select("id").ilike("pseudo", username).limit(1).maybeSingle();
  if (duplicateError) return json({ error: "profile_check_failed" }, 500);
  if (duplicate) return json({ error: "username_exists" }, 409);

  const [firstName, ...lastParts] = fullName.split(" ");
  const lastName = lastParts.join(" ");
  const email = `${username}@drivers.tourneo.invalid`;
  const { data: created, error: createError } = await db.auth.admin.createUser({
    email, password, email_confirm: true,
    user_metadata: { pseudo: username, first_name: firstName, last_name: lastName },
    app_metadata: { account_kind: "tourneo_driver" },
  });
  if (createError || !created.user) {
    const duplicateAuth = /already|registered|exists|duplicate|unique/i.test(createError?.message ?? "");
    return json({ error: duplicateAuth ? "username_exists" : "auth_user_creation_failed" }, duplicateAuth ? 409 : 400);
  }

  const { error: profileUpsertError } = await db.from("profiles").upsert({
    id: created.user.id, pseudo: username, first_name: firstName, last_name: lastName, updated_at: new Date().toISOString(),
  }, { onConflict: "id" });
  if (profileUpsertError) {
    await db.auth.admin.deleteUser(created.user.id);
    if (profileUpsertError.code === "23505") return json({ error: "username_exists" }, 409);
    return json({ error: "profile_creation_failed", detail: profileUpsertError.message }, 500);
  }

  const { error: memberInsertError } = await db.from("shop_members").insert({ shop_id: shopId, user_id: created.user.id, role: "driver", is_active: true });
  if (memberInsertError) {
    await db.auth.admin.deleteUser(created.user.id);
    return json({ error: memberInsertError.code === "23505" ? "already_member" : "membership_creation_failed", detail: memberInsertError.message }, 500);
  }
  return json({ id: created.user.id, username, full_name: fullName, shop_id: shopId }, 201);
});
