-- This migration used a separate multi-shop schema (shop_members, delivery_routes,
-- shop-scoped products) that is not part of the active TOURNEO V3 schema.
-- The admin-drivers.js experiment was never connected to an HTML page. Current
-- TOURNEO stock, cash, tours and payroll use the schema from migrations 001/002
-- and the focused migrations 003-009. Keep this version as a no-op so Supabase
-- can record the historical slot and continue applying later migrations.
begin;
commit;
