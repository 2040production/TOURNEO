-- The status sync Edge Function uses the service role to verify which
-- orders belong to the authenticated driver before filtering its outbox.
-- Keep this privilege limited to read-only access on orders.
grant select on table public.orders to service_role;
