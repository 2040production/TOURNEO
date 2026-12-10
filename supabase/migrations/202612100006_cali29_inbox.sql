-- Keep confirmed Cali29 orders in a separate admin inbox. They never enter
-- TOURNEO's operational orders, tours, assignments, stock, or cash flows.
begin;

create table if not exists public.cali29_confirmed_orders (
  id uuid primary key default gen_random_uuid(),
  external_reference text not null unique,
  customer_name text not null default 'Client',
  customer_phone text not null default '',
  delivery jsonb not null default '{}'::jsonb,
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  totals jsonb not null default '{}'::jsonb,
  total numeric(12,2) not null default 0 check (total >= 0),
  original_payload jsonb not null,
  status text not null default 'received' check (status in ('received','manually_entered')),
  received_at timestamptz not null default now(),
  manually_entered_at timestamptz,
  manually_entered_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create index if not exists cali29_confirmed_orders_status_received_idx
  on public.cali29_confirmed_orders(status, received_at desc);
do $$
begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname='supabase_realtime' and schemaname='public' and tablename='cali29_confirmed_orders'
    ) then
    alter publication supabase_realtime add table public.cali29_confirmed_orders;
  end if;
end;
$$;
alter table public.cali29_confirmed_orders enable row level security;
revoke all on public.cali29_confirmed_orders from public, anon;
grant select on public.cali29_confirmed_orders to authenticated;
drop policy if exists cali29_confirmed_orders_admin_read
  on public.cali29_confirmed_orders;
create policy cali29_confirmed_orders_admin_read
  on public.cali29_confirmed_orders for select to authenticated
  using ((select public.is_admin()));

create or replace function public.receive_cali29_order(p_order jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_status text;
  v_inserted boolean := false;
  v_reference text;
  v_total numeric(12,2);
begin
  if jsonb_typeof(p_order) is distinct from 'object'
    or nullif(trim(p_order->>'reference'),'') is null
    or jsonb_typeof(p_order->'items') is distinct from 'array'
    or jsonb_array_length(p_order->'items') = 0
    or jsonb_typeof(p_order->'delivery') is distinct from 'object' then
    raise exception 'invalid_cali29_order' using errcode='22023';
  end if;
  v_reference := trim(p_order->>'reference');
  v_total := nullif(p_order->>'total','')::numeric;
  if v_total is null or v_total < 0 then
    raise exception 'invalid_cali29_total' using errcode='22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_order->'items') as elements(item)
    where nullif(trim(item->>'name'),'') is null
      or coalesce(nullif(item->>'quantity','')::numeric,0) <= 0
      or coalesce(nullif(item->>'unit_price','')::numeric,-1) < 0
  ) then raise exception 'invalid_cali29_item' using errcode='22023'; end if;

  insert into public.cali29_confirmed_orders(
    external_reference, customer_name, customer_phone, delivery, items,
    totals, total, original_payload
  ) values (
    v_reference, coalesce(nullif(trim(p_order->>'customer_name'),''),'Client'),
    coalesce(p_order->>'customer_phone',''), p_order->'delivery', p_order->'items',
    coalesce(p_order->'totals','{}'::jsonb), v_total, p_order
  ) on conflict (external_reference) do nothing
  returning id, status into v_id, v_status;
  v_inserted := found;
  if not v_inserted then
    select id, status into v_id, v_status from public.cali29_confirmed_orders
    where external_reference=v_reference;
  end if;
  return jsonb_build_object('id',v_id,'duplicate',not v_inserted,'status',v_status);
end;
$$;
revoke all on function public.receive_cali29_order(jsonb) from public, anon, authenticated;
grant execute on function public.receive_cali29_order(jsonb) to service_role;

create or replace function public.mark_cali29_order_manually_entered(p_order_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_order public.cali29_confirmed_orders%rowtype;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into v_order from public.cali29_confirmed_orders where id=p_order_id for update;
  if not found then raise exception 'cali29_order_not_found' using errcode='P0002'; end if;
  if v_order.status='manually_entered' then return; end if;
  update public.cali29_confirmed_orders
  set status='manually_entered', manually_entered_at=now(), manually_entered_by=(select auth.uid())
  where id=p_order_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
  values((select auth.uid()),'cali29_order_manually_entered','cali29_confirmed_order',p_order_id::text,
    jsonb_build_object('status',v_order.status),
    jsonb_build_object('status','manually_entered','external_reference',v_order.external_reference));
end;
$$;
revoke all on function public.mark_cali29_order_manually_entered(uuid) from public, anon;
grant execute on function public.mark_cali29_order_manually_entered(uuid) to authenticated;
commit;
