
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!url || !anonKey || !serviceKey) {
    console.error("SERVER_NOT_CONFIGURED");
    return json({ error: "server_not_configured" }, 500);
  }

  const authorization = req.headers.get("Authorization");

  if (!authorization?.startsWith("Bearer ")) {
    return json({ error: "unauthorized" }, 401);
  }

  const caller = createClient(url, anonKey, {
    global: {
      headers: { Authorization: authorization },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data: userData, error: userError } =
    await caller.auth.getUser();

  if (userError || !userData.user) {
    console.error("AUTHENTICATION_ERROR:", userError?.message);
    return json({ error: "unauthorized" }, 401);
  }

  const admin = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data: adminProfile, error: profileError } = await admin
    .from("profiles")
    .select("role, active")
    .eq("id", userData.user.id)
    .maybeSingle();

  if (profileError) {
    console.error("PROFILE_CHECK_ERROR:", {
      message: profileError.message,
      code: profileError.code,
      details: profileError.details,
      hint: profileError.hint,
    });

    return json({
      error: "profile_check_failed",
      details: profileError.message,
      code: profileError.code,
    }, 500);
  }

  if (!adminProfile?.active || adminProfile.role !== "admin") {
    return json({ error: "admin_required" }, 403);
  }

  let body: {
    username?: string;
    password?: string;
    full_name?: string;
  };

  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const username = String(body.username ?? "")
    .trim()
    .toLowerCase();

  const password = String(body.password ?? "");
  const fullName = String(body.full_name ?? username).trim();

  if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
    return json({ error: "invalid_username" }, 400);
  }

  if (password.length < 10 || password.length > 72) {
    return json({ error: "invalid_password" }, 400);
  }

  if (!fullName || fullName.length > 80) {
    return json({ error: "invalid_name" }, 400);
  }

  const email = `${username}@drivers.tourneo.invalid`;

  const { data: created, error: createError } =
    await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        username,
      },
      app_metadata: {
        role: "driver",
      },
    });

  if (createError) {
    console.error("AUTH_USER_CREATION_ERROR:", {
      message: createError.message,
      status: createError.status,
    });

    const duplicate =
      /already|registered|exists/i.test(createError.message);

    return json(
      {
        error: duplicate
          ? "username_exists"
          : "auth_user_creation_failed",
        details: createError.message,
      },
      duplicate ? 409 : 400,
    );
  }

  const { error: insertError } = await admin
    .from("profiles")
    .insert({
      id: created.user.id,
      full_name: fullName,
      username,
      role: "driver",
      active: true,
    });

  if (insertError) {
    console.error("PROFILE_CREATION_ERROR:", {
      message: insertError.message,
      code: insertError.code,
      details: insertError.details,
      hint: insertError.hint,
    });

    // Roll back Auth user so no orphaned login remains.
    const { error: deleteError } =
      await admin.auth.admin.deleteUser(created.user.id);

    if (deleteError) {
      console.error("AUTH_ROLLBACK_ERROR:", deleteError.message);
    }

    if (insertError.code === "23505") {
      return json({ error: "username_exists" }, 409);
    }

    return json({
      error: "profile_creation_failed",
      details: insertError.message,
      code: insertError.code,
    }, 500);
  }

  return json({
    id: created.user.id,
    username,
    full_name: fullName,
  }, 201);
});
