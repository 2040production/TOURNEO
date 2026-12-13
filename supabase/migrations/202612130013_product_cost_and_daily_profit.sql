-- Coût d’achat par unité de stock et bénéfice estimé sur la période du tableau de bord.
begin;

create table if not exists public.product_costs (
  product_id uuid primary key references public.products(id) on delete cascade,
  purchase_cost_per_unit_cents bigint check (purchase_cost_per_unit_cents is null or purchase_cost_per_unit_cents >= 0),
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);
alter table public.product_costs enable row level security;
drop policy if exists product_costs_admin_read on public.product_costs;
create policy product_costs_admin_read on public.product_costs
  for select to authenticated using ((select public.is_admin()));
revoke all on public.product_costs from public,anon;
grant select on public.product_costs to authenticated;
revoke insert,update,delete on public.product_costs from authenticated;

-- Valeurs d’achat communiquées par l’administrateur (en centimes par gramme).
insert into public.product_costs(product_id,purchase_cost_per_unit_cents)
select p.id,v.cost_cents
from (values
  ('zip',2200::bigint),
  ('lemon mint 180-390u (golden farms)',4200::bigint),
  ('ice cream cake 73-160u (farm hash)',340::bigint),
  ('diamond og',490::bigint)
) as v(product_name,cost_cents)
join public.products p on lower(p.name)=v.product_name and upper(p.unit)='G'
on conflict (product_id) do update set purchase_cost_per_unit_cents=excluded.purchase_cost_per_unit_cents,
  updated_by=null,updated_at=now();

create table if not exists public.order_item_costs (
  order_item_id uuid primary key references public.order_items(id) on delete cascade,
  purchase_cost_per_unit_cents bigint not null check (purchase_cost_per_unit_cents >= 0),
  captured_at timestamptz not null default now()
);
alter table public.order_item_costs enable row level security;
drop policy if exists order_item_costs_admin_read on public.order_item_costs;
create policy order_item_costs_admin_read on public.order_item_costs
  for select to authenticated using ((select public.is_admin()));
revoke all on public.order_item_costs from public,anon;
grant select on public.order_item_costs to authenticated;
revoke insert,update,delete on public.order_item_costs from authenticated;

-- Nouvelle version atomique du RPC pour permettre de renseigner le coût dès la création.
create or replace function public.create_product_with_initial_stock_v2(
  p_name text,
  p_unit text,
  p_initial_stock numeric,
  p_purchase_cost_per_unit_cents bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product_id uuid;
  v_name text;
  v_unit text;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  v_name := nullif(btrim(coalesce(p_name,'')), '');
  v_unit := nullif(btrim(coalesce(p_unit,'')), '');
  if v_name is null or v_unit is null or length(v_name)>120 or length(v_unit)>40 then
    raise exception 'product_name_and_unit_required' using errcode='22023';
  end if;
  if p_initial_stock is null or p_initial_stock < 0 or p_initial_stock<>round(p_initial_stock,3) then
    raise exception 'invalid_initial_stock' using errcode='22023';
  end if;
  if p_purchase_cost_per_unit_cents is not null and p_purchase_cost_per_unit_cents < 0 then
    raise exception 'invalid_purchase_cost' using errcode='22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(lower(v_name)||'|'||lower(v_unit),0));
  if exists (
    select 1 from public.products p
    where lower(btrim(p.name))=lower(v_name)
      and lower(btrim(p.unit))=lower(v_unit)
  ) then
    raise exception 'product_already_exists' using errcode='23505';
  end if;

  insert into public.products(name,unit,default_price,active)
  values(v_name,v_unit,0,true)
  returning id into v_product_id;
  if p_purchase_cost_per_unit_cents is not null then
    insert into public.product_costs(product_id,purchase_cost_per_unit_cents,updated_by)
    values(v_product_id,p_purchase_cost_per_unit_cents,(select auth.uid()));
  end if;

  if p_initial_stock > 0 then
    insert into public.stock_balances(location,product_id,quantity_on_hand)
    values('central',v_product_id,p_initial_stock);
    insert into public.stock_movements(product_id,movement_type,quantity,note,created_by)
    values(v_product_id,'adjustment',p_initial_stock,'Stock initial à la création du produit',(select auth.uid()));
  end if;

  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
  values((select auth.uid()),'product_created','product',v_product_id::text,
    jsonb_build_object('name',v_name,'unit',v_unit,'initial_stock',p_initial_stock,
      'purchase_cost_per_unit_cents',p_purchase_cost_per_unit_cents));
  if p_initial_stock > 0 then
    insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'central_stock_received','product',v_product_id::text,
      jsonb_build_object('quantity',p_initial_stock,'note','Stock initial à la création du produit'));
  end if;
  return v_product_id;
end;
$$;
revoke all on function public.create_product_with_initial_stock_v2(text,text,numeric,bigint) from public,anon;
grant execute on function public.create_product_with_initial_stock_v2(text,text,numeric,bigint) to authenticated;

create or replace function public.admin_set_product_purchase_cost(
  p_product_id uuid,
  p_purchase_cost_per_unit_cents bigint
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous bigint;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if p_purchase_cost_per_unit_cents is not null and p_purchase_cost_per_unit_cents < 0 then
    raise exception 'invalid_purchase_cost' using errcode='22023';
  end if;
  perform 1 from public.products where id=p_product_id for update;
  if not found then raise exception 'product_not_found' using errcode='P0002'; end if;
  select purchase_cost_per_unit_cents into v_previous from public.product_costs where product_id=p_product_id;
  insert into public.product_costs(product_id,purchase_cost_per_unit_cents,updated_by,updated_at)
  values(p_product_id,p_purchase_cost_per_unit_cents,(select auth.uid()),now())
  on conflict (product_id) do update set purchase_cost_per_unit_cents=excluded.purchase_cost_per_unit_cents,
    updated_by=excluded.updated_by,updated_at=excluded.updated_at;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
  values((select auth.uid()),'product_purchase_cost_changed','product',p_product_id::text,
    jsonb_build_object('purchase_cost_per_unit_cents',v_previous),
    jsonb_build_object('purchase_cost_per_unit_cents',p_purchase_cost_per_unit_cents));
end;
$$;
revoke all on function public.admin_set_product_purchase_cost(uuid,bigint) from public,anon;
grant execute on function public.admin_set_product_purchase_cost(uuid,bigint) to authenticated;

create or replace function public.admin_list_product_costs()
returns table(product_id uuid,purchase_cost_per_unit_cents bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  return query select pc.product_id,pc.purchase_cost_per_unit_cents from public.product_costs pc;
end;
$$;
revoke all on function public.admin_list_product_costs() from public,anon;
grant execute on function public.admin_list_product_costs() to authenticated;

-- Au passage d’une commande à livrée, fige le coût connu pour conserver l’historique.
create or replace function public.snapshot_delivered_order_item_costs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'delivered' and (tg_op='INSERT' or old.status is distinct from 'delivered') then
    insert into public.order_item_costs(order_item_id,purchase_cost_per_unit_cents)
    select oi.id,pc.purchase_cost_per_unit_cents
    from public.order_items oi
    join public.product_costs pc on pc.product_id=oi.product_id
    where oi.order_id=new.id
      and pc.purchase_cost_per_unit_cents is not null
    on conflict (order_item_id) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.snapshot_delivered_order_item_costs() from public,anon,authenticated;
drop trigger if exists snapshot_delivered_order_item_costs on public.orders;
create trigger snapshot_delivered_order_item_costs
  after insert or update of status on public.orders
  for each row execute function public.snapshot_delivered_order_item_costs();

create or replace function public.admin_get_sales_summary(p_days integer default 30)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Europe/Paris')::date;
  v_start date;
  v_summary jsonb;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if p_days is null or p_days < 1 or p_days > 366 then
    raise exception 'invalid_sales_period' using errcode='22023';
  end if;
  v_start := v_today - (p_days - 1);

  with days as (
    select gs.day::date as day
    from generate_series(v_start::timestamp, v_today::timestamp, interval '1 day') as gs(day)
  ), item_costs as (
    select oi.order_id,
      coalesce(sum(round(oi.quantity * coalesce(oic.purchase_cost_per_unit_cents,pc.purchase_cost_per_unit_cents)))::bigint,0) as cost_cents,
      count(*) filter (where coalesce(oic.purchase_cost_per_unit_cents,pc.purchase_cost_per_unit_cents) is null)::bigint as uncosted_items_count,
      count(*)::bigint as item_count
    from public.order_items oi
    left join public.order_item_costs oic on oic.order_item_id=oi.id
    left join public.product_costs pc on pc.product_id=oi.product_id
    group by oi.order_id
  ), sales as (
    select
      (o.delivered_at at time zone 'Europe/Paris')::date as sale_day,
      coalesce(sum(o.collected_amount),0)::bigint as amount_cents,
      count(*)::bigint as deliveries_count,
      coalesce(sum(ic.cost_cents),0)::bigint as cost_cents,
      coalesce(sum(case when ic.item_count is null then 1 else ic.uncosted_items_count end),0)::bigint as uncosted_items_count
    from public.orders o
    left join item_costs ic on ic.order_id=o.id
    where o.source_system in ('tourneo','cali29')
      and o.status='delivered'
      and o.delivered_at is not null
      and o.delivered_at >= (v_start::timestamp at time zone 'Europe/Paris')
      and o.delivered_at < ((v_today + 1)::timestamp at time zone 'Europe/Paris')
    group by (o.delivered_at at time zone 'Europe/Paris')::date
  )
  select jsonb_build_object(
    'total_cents', coalesce((select sum(s.amount_cents)::bigint from sales s),0),
    'deliveries_count', coalesce((select sum(s.deliveries_count)::bigint from sales s),0),
    'total_cost_cents', coalesce((select sum(s.cost_cents)::bigint from sales s),0),
    'uncosted_items_count', coalesce((select sum(s.uncosted_items_count)::bigint from sales s),0),
    'net_profit_cents', case
      when coalesce((select sum(s.uncosted_items_count) from sales s),0)=0
        then coalesce((select sum(s.amount_cents-s.cost_cents)::bigint from sales s),0)
      else null end,
    'days', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day',to_char(d.day,'YYYY-MM-DD'),
        'amount_cents',coalesce(s.amount_cents,0),
        'cost_cents',coalesce(s.cost_cents,0),
        'uncosted_items_count',coalesce(s.uncosted_items_count,0),
        'net_profit_cents',case when coalesce(s.uncosted_items_count,0)=0 then coalesce(s.amount_cents-s.cost_cents,0) else null end,
        'deliveries_count',coalesce(s.deliveries_count,0)
      ) order by d.day)
      from days d left join sales s on s.sale_day=d.day
    ),'[]'::jsonb)
  ) into v_summary;
  return v_summary;
end;
$$;
revoke all on function public.admin_get_sales_summary(integer) from public,anon;
grant execute on function public.admin_get_sales_summary(integer) to authenticated;
notify pgrst,'reload schema';
commit;
