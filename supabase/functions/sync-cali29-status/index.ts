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
    if (profileError || !profile?.active || !["admin", "driver"].includes(profile.role)) return reply({ error: "active_team_member_required" }, 403);
    const endpoint = Deno.env.get("CALI29_STATUS_SYNC_URL");
    const token = Deno.env.get("CALI29_STATUS_SYNC_TOKEN");
    const apiKey = Deno.env.get("CALI29_STATUS_SYNC_API_KEY");
    if (!endpoint || !token || !apiKey) return reply({ error: "cali29_sync_not_configured" }, 503);
    const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    let ownedOrderIds: string[] | null = null;
    if (profile.role === "driver") {
      const { data: ownedOrders, error: ownedOrdersError } = await db.from("orders").select("id")
        .eq("assigned_driver_id", auth.user.id)
        .in("status", ["in_delivery", "delivered", "not_delivered", "cancelled"])
        .limit(500);
      if (ownedOrdersError) throw ownedOrdersError;
      ownedOrderIds = (ownedOrders || []).map((order) => order.id);
      if (!ownedOrderIds.length) return reply({ success: true, processed: 0, delivered: 0, failed: 0, pending: 0 });
    }
    let eventQuery = db.from("cali29_status_sync_outbox").select("id,external_reference,operational_order_id,status,event_key,attempts").is("delivered_at", null).order("id").limit(50);
    if (ownedOrderIds) eventQuery = eventQuery.in("operational_order_id", ownedOrderIds);
    const { data: events, error } = await eventQuery;
    if (error) throw error;
    let delivered = 0, failed = 0, superseded = 0;
    for (const event of events || []) {
      try {
        // If a later event for this order was already accepted by CALI29,
        // never replay an obsolete status (for example confirmed after cancelled).
        const { data: newerDelivered, error: newerError } = await db.from("cali29_status_sync_outbox")
          .select("id,event_key,status")
          .eq("external_reference", event.external_reference)
          .gt("id", event.id)
          .not("delivered_at", "is", null)
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (newerError) throw newerError;
        if (newerDelivered) {
          const { error: supersedeError } = await db.from("cali29_status_sync_outbox")
            .update({ delivered_at: new Date().toISOString(), attempts: event.attempts + 1,
              last_error: `Superseded by delivered event ${newerDelivered.event_key}`.slice(0, 1000) })
            .eq("id", event.id).is("delivered_at", null);
          if (supersedeError) throw supersedeError;
          superseded++;
          continue;
        }
        let photos: {name:string, type:string, base64:string}[] = [];
        if(event.status==="on_hold"){
          const {data:files,error:fe}=await db.from("order_hold_photos").select("path").eq("reference",event.external_reference);
          if(fe)throw fe;
          for(const file of files||[]){
            const {data:blob,error:be}=await db.storage.from("order-hold-photos").download(file.path);
            if(be||!blob)throw new Error("hold_photo_unavailable");
            const bytes=new Uint8Array(await blob.arrayBuffer());
            let binary="";for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
            photos.push({name:file.path.split("/").pop()!,type:blob.type,base64:btoa(binary)});
          }
        }
        const {data:hold}=await db.from("order_holds").select("reason").eq("reference",event.external_reference).maybeSingle();
        const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", apikey: apiKey, "x-tourneo-sync-token": token }, body: JSON.stringify({ reference: event.external_reference, status: event.status, event_key: event.event_key, tourneo_order_id: event.operational_order_id, hold_reason:hold?.reason||"", photos }) });
        if (!response.ok) throw new Error(`CALI29 HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
        const { error: updateError } = await db.from("cali29_status_sync_outbox").update({ delivered_at: new Date().toISOString(), attempts: event.attempts + 1, last_error: null }).eq("id", event.id).is("delivered_at", null);
        if (updateError) throw updateError;
        delivered++;
      } catch (error) {
        const message = error instanceof Error ? error.message : "sync_failed";
        await db.from("cali29_status_sync_outbox").update({ attempts: event.attempts + 1, last_error: message.slice(0, 1000) }).eq("id", event.id).is("delivered_at", null);
        failed++;
      }
    }
    let pendingQuery = db.from("cali29_status_sync_outbox").select("id", { count: "exact", head: true }).is("delivered_at", null);
    if (ownedOrderIds) pendingQuery = pendingQuery.in("operational_order_id", ownedOrderIds);
    const { count: pending } = await pendingQuery;
    return reply({ success: true, processed: (events || []).length, delivered, superseded, failed, pending: pending || 0 });
  } catch (error) {
    console.error("sync-cali29-status", error);
    return reply({ error: error instanceof Error ? error.message : "sync_failed" }, 500);
  }
});
