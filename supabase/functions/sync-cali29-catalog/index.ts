import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Public catalogue only. No caller-supplied prices are accepted.
const source = "https://vexntpftkynijqssqwro.supabase.co/rest/v1/products";
const publicKey = "sb_publishable_H3A8FpzVAIjYUuOMoAKVuw_SKNwedEz";
const reply = (data: unknown, status = 200) => Response.json(data, { status });
Deno.serve(async req => {
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  try {
    const url = new URL(source);
    url.searchParams.set("select", "name,product_prices(quantity_min,total_price,city)");
    url.searchParams.set("status", "eq.published");
    const response = await fetch(url, { headers: { apikey: publicKey } });
    if (!response.ok) throw new Error("catalog_unavailable");
    const products = await response.json();
    if (!Array.isArray(products) || !products.length) throw new Error("empty_catalog");
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const { error } = await db.rpc("sync_cali29_catalog_prices", { p_products: products });
    if (error) throw error;
    return reply({ success: true });
  } catch (error) {
    console.error("catalog_sync_failed", error);
    return reply({ error: "catalog_sync_failed" }, 502);
  }
});
