-- TOURNEO V3: RPC transactionnelles pour affectation, livraison, stocks et clôture.
-- À appliquer après 202612090001_initial_schema.sql.

-- Convertit les montants décimaux initiaux en centimes entiers, sans changer
-- la valeur monétaire des lignes déjà présentes.
alter table public.products alter column default_price type bigint using round(default_price * 100)::bigint;
alter table public.orders alter column expected_total type bigint using round(expected_total * 100)::bigint;
alter table public.orders alter column collected_amount type bigint using round(collected_amount * 100)::bigint;
alter table public.order_items drop column line_total;
alter table public.order_items alter column unit_price type bigint using round(unit_price * 100)::bigint;
alter table public.order_items add column line_total bigint generated always as (round(quantity * unit_price)::bigint) stored;
alter table public.cash_entries alter column amount type bigint using round(amount * 100)::bigint;
alter table public.tour_closures drop column variance;
alter table public.tour_closures alter column expected_cash type bigint using round(expected_cash * 100)::bigint;
alter table public.tour_closures alter column actual_cash type bigint using round(actual_cash * 100)::bigint;
alter table public.tour_closures add column variance bigint generated always as (actual_cash - expected_cash) stored;

create table public.order_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id),
  actor_id uuid references public.profiles(id),
  action text not null,
  old_status text,
  new_status text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index order_events_order_date_idx on public.order_events(order_id, created_at desc);
alter table public.order_events enable row level security;
create policy order_events_read_visible_order on public.order_events for select to authenticated
  using ((select public.is_admin()) or exists (
    select 1 from public.orders o where o.id = order_id
      and o.assigned_driver_id = (select auth.uid()) and (select public.is_active_user())
  ));

create table public.sync_actions (
  actor_id uuid not null references public.profiles(id),
  action_id uuid not null,
  entity_id uuid,
  action text not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (actor_id, action_id)
);
alter table public.sync_actions enable row level security;
create policy sync_actions_admin_read on public.sync_actions for select to authenticated
  using ((select public.is_admin()));
grant select on public.order_events, public.sync_actions to authenticated;

create or replace function public.create_tour(p_driver_id uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_tour_id uuid;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode = '42501'; end if;
  if not exists(select 1 from public.profiles p where p.id=p_driver_id and p.role='driver' and p.active) then
    raise exception 'active_driver_required' using errcode = '22023';
  end if;
  insert into public.tours(driver_id,status,created_by) values(p_driver_id,'planned',(select auth.uid())) returning id into v_tour_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'tour_created','tour',v_tour_id::text,jsonb_build_object('driver_id',p_driver_id));
  return v_tour_id;
end;
$$;

create or replace function public.start_tour(p_tour_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_tour public.tours%rowtype;
begin
  if not (select public.is_active_user()) or (select auth.uid()) is null then raise exception 'active_user_required' using errcode='42501'; end if;
  select * into v_tour from public.tours t where t.id=p_tour_id for update;
  if not found or v_tour.driver_id is distinct from (select auth.uid()) or v_tour.status<>'planned' then
    raise exception 'tour_not_startable' using errcode='42501';
  end if;
  update public.tours t set status='in_progress',started_at=now(),updated_at=now() where t.id=p_tour_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'tour_started','tour',p_tour_id::text,to_jsonb(v_tour),jsonb_build_object('status','in_progress'));
end;
$$;

create or replace function public.create_order_with_items(
  p_customer_name text,p_address text,p_instructions text,p_expected_total numeric,p_items jsonb
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_order_id uuid; v_item jsonb; v_product public.products%rowtype; v_quantity numeric(12,3); v_price numeric(12,2);
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if nullif(trim(coalesce(p_customer_name,'')),'') is null or nullif(trim(coalesce(p_address,'')),'') is null
    or p_expected_total is null or p_expected_total<0 then
    raise exception 'invalid_order' using errcode='22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) is distinct from 'array' then raise exception 'invalid_order_items' using errcode='22023'; end if;
  if jsonb_array_length(p_items)=0 then raise exception 'order_items_required' using errcode='22023'; end if;
  insert into public.orders(customer_name,address,instructions,expected_total,created_by)
    values(trim(p_customer_name),trim(p_address),coalesce(p_instructions,''),round(p_expected_total*100)::bigint,(select auth.uid()))
    returning id into v_order_id;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_quantity:=nullif(v_item->>'quantity','')::numeric;
    v_price:=nullif(v_item->>'unit_price','')::numeric;
    select * into v_product from public.products p where p.id=(v_item->>'product_id')::uuid and p.active for share;
    if not found or v_quantity is null or v_quantity<=0 or v_price is null or v_price<0 then
      raise exception 'invalid_order_item' using errcode='22023';
    end if;
    insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
      values(v_order_id,v_product.id,v_product.name,v_product.unit,v_quantity,round(v_price*100)::bigint);
  end loop;
  insert into public.order_events(order_id,actor_id,action,new_status,details)
    values(v_order_id,(select auth.uid()),'created','pending',jsonb_build_object('items_count',jsonb_array_length(p_items)));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'order_created','order',v_order_id::text,jsonb_build_object('expected_total_cents',round(p_expected_total*100)::bigint,'items',p_items));
  return v_order_id;
end;
$$;

create or replace function public.assign_order(p_order_id uuid,p_driver_id uuid,p_tour_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_order public.orders%rowtype; v_tour public.tours%rowtype; v_item record; v_balance public.stock_balances%rowtype;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode = '42501'; end if;
  if not exists(select 1 from public.profiles p where p.id=p_driver_id and p.role='driver' and p.active) then
    raise exception 'active_driver_required' using errcode = '22023';
  end if;
  select * into v_tour from public.tours t where t.id=p_tour_id and t.driver_id=p_driver_id for update;
  if not found or v_tour.status not in ('planned','in_progress') then raise exception 'invalid_tour' using errcode = '22023'; end if;
  select * into v_order from public.orders o where o.id=p_order_id for update;
  if not found or v_order.status not in ('pending','assigned','not_delivered') then raise exception 'order_not_assignable' using errcode = '22023'; end if;
  if not exists(select 1 from public.order_items i where i.order_id=p_order_id) then raise exception 'order_has_no_items' using errcode = '22023'; end if;
  if v_order.status='assigned' and v_order.assigned_driver_id is not null then
    perform b.id from public.stock_balances b join public.order_items i on i.product_id=b.product_id
      where i.order_id=p_order_id and b.location='driver' and b.driver_id in (v_order.assigned_driver_id,p_driver_id)
      order by b.driver_id,b.product_id for update of b;
  else
    perform b.id from public.stock_balances b join public.order_items i on i.product_id=b.product_id
      where i.order_id=p_order_id and b.location='driver' and b.driver_id=p_driver_id
      order by b.driver_id,b.product_id for update of b;
  end if;

  -- Libère l'ancienne réservation avant de réattribuer une commande.
  if v_order.status='assigned' and v_order.assigned_driver_id is not null then
    for v_item in select i.product_id,sum(i.quantity) quantity from public.order_items i
      where i.order_id=p_order_id and i.product_id is not null group by i.product_id order by i.product_id loop
      update public.stock_balances b set quantity_reserved=b.quantity_reserved-v_item.quantity,updated_at=now()
        where b.location='driver' and b.driver_id=v_order.assigned_driver_id and b.product_id=v_item.product_id
          and b.quantity_reserved>=v_item.quantity;
      if not found then raise exception 'reservation_state_invalid' using errcode = '23514'; end if;
    end loop;
  end if;

  for v_item in select i.product_id,sum(i.quantity) quantity from public.order_items i
    where i.order_id=p_order_id group by i.product_id order by i.product_id loop
    if v_item.product_id is null then raise exception 'order_item_product_required' using errcode = '22023'; end if;
    select * into v_balance from public.stock_balances b where b.location='driver'
      and b.driver_id=p_driver_id and b.product_id=v_item.product_id for update;
    if not found or v_balance.quantity_on_hand-v_balance.quantity_reserved<v_item.quantity then
      raise exception 'insufficient_driver_stock' using errcode = '23514';
    end if;
    update public.stock_balances b set quantity_reserved=b.quantity_reserved+v_item.quantity,updated_at=now() where b.id=v_balance.id;
  end loop;
  update public.orders o set assigned_driver_id=p_driver_id,tour_id=p_tour_id,status='assigned',updated_at=now() where o.id=p_order_id;
  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
    values(p_order_id,(select auth.uid()),'assigned',v_order.status,'assigned',jsonb_build_object('driver_id',p_driver_id,'tour_id',p_tour_id));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'order_assigned','order',p_order_id::text,to_jsonb(v_order),jsonb_build_object('driver_id',p_driver_id,'tour_id',p_tour_id));
end;
$$;

create or replace function public.cancel_order(p_order_id uuid,p_note text default '')
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_order public.orders%rowtype; v_item record;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into v_order from public.orders o where o.id=p_order_id for update;
  if not found or v_order.status not in ('pending','assigned','in_delivery') then raise exception 'order_not_cancellable' using errcode='22023'; end if;
  if v_order.status in ('assigned','in_delivery') then
    perform b.id from public.stock_balances b join public.order_items i on i.product_id=b.product_id
      where i.order_id=p_order_id and b.location='driver' and b.driver_id=v_order.assigned_driver_id
      order by b.driver_id,b.product_id for update of b;
    for v_item in select i.product_id,sum(i.quantity) quantity from public.order_items i where i.order_id=p_order_id and i.product_id is not null
      group by i.product_id order by i.product_id loop
      update public.stock_balances b set quantity_reserved=b.quantity_reserved-v_item.quantity,updated_at=now()
        where b.location='driver' and b.driver_id=v_order.assigned_driver_id and b.product_id=v_item.product_id and b.quantity_reserved>=v_item.quantity;
      if not found then raise exception 'reservation_state_invalid' using errcode='23514'; end if;
      insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'release',v_item.quantity,'Commande annulée',(select auth.uid()));
    end loop;
  end if;
  update public.orders o set status='cancelled',cancelled_at=now(),updated_at=now() where o.id=p_order_id;
  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
    values(p_order_id,(select auth.uid()),'cancelled',v_order.status,'cancelled',jsonb_build_object('note',coalesce(p_note,'')));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'order_cancelled','order',p_order_id::text,to_jsonb(v_order),jsonb_build_object('note',coalesce(p_note,'')));
end;
$$;

create or replace function public.record_order_outcome(
  p_order_id uuid,p_status text,p_collected_amount numeric,p_reason text,p_action_id uuid
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_order public.orders%rowtype; v_tour public.tours%rowtype; v_tour_id uuid; v_item record; v_balance public.stock_balances%rowtype; v_existing jsonb;
begin
  if not (select public.is_active_user()) or (select auth.uid()) is null then raise exception 'active_user_required' using errcode = '42501'; end if;
  if p_action_id is null then raise exception 'action_id_required' using errcode = '22023'; end if;
  if p_status is null or p_status not in ('in_delivery','delivered','not_delivered') then raise exception 'invalid_driver_status' using errcode = '22023'; end if;
  select s.result into v_existing from public.sync_actions s where s.actor_id=(select auth.uid()) and s.action_id=p_action_id;
  if found then return v_existing; end if;
  select o.tour_id into v_tour_id from public.orders o where o.id=p_order_id;
  if not found or v_tour_id is null then raise exception 'order_tour_required' using errcode = '22023'; end if;
  select * into v_tour from public.tours t where t.id=v_tour_id for update;
  if not found or v_tour.driver_id is distinct from (select auth.uid()) then raise exception 'tour_not_owned' using errcode = '42501'; end if;
  select * into v_order from public.orders o where o.id=p_order_id for update;
  if not found or v_order.assigned_driver_id is distinct from (select auth.uid()) or v_order.tour_id is distinct from v_tour_id then raise exception 'order_not_assigned_to_user' using errcode = '42501'; end if;
  -- Recheck after the row lock so concurrent retries cannot duplicate effects.
  select s.result into v_existing from public.sync_actions s where s.actor_id=(select auth.uid()) and s.action_id=p_action_id;
  if found then return v_existing; end if;
  if p_status='in_delivery' then
    if v_order.status<>'assigned' or v_tour.status<>'in_progress' then raise exception 'invalid_status_transition' using errcode = '22023'; end if;
    update public.orders o set status='in_delivery',started_at=coalesce(o.started_at,now()),updated_at=now() where o.id=p_order_id;
  elsif p_status='delivered' then
    if v_order.status<>'in_delivery' or p_collected_amount is null or p_collected_amount<0 then raise exception 'invalid_delivery' using errcode = '22023'; end if;
    for v_item in select i.product_id,sum(i.quantity) quantity from public.order_items i where i.order_id=p_order_id
      group by i.product_id order by i.product_id loop
      if v_item.product_id is null then raise exception 'order_item_product_required' using errcode = '22023'; end if;
      select * into v_balance from public.stock_balances b where b.location='driver' and b.driver_id=v_order.assigned_driver_id
        and b.product_id=v_item.product_id for update;
      if not found or v_balance.quantity_reserved<v_item.quantity or v_balance.quantity_on_hand<v_item.quantity then raise exception 'stock_reservation_invalid' using errcode = '23514'; end if;
      update public.stock_balances b set quantity_on_hand=b.quantity_on_hand-v_item.quantity,
        quantity_reserved=b.quantity_reserved-v_item.quantity,updated_at=now() where b.id=v_balance.id;
      insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'sale',v_item.quantity,'Vente lors de la livraison',(select auth.uid()));
    end loop;
    update public.orders o set status='delivered',collected_amount=round(p_collected_amount*100)::bigint,updated_at=now() where o.id=p_order_id;
    insert into public.cash_entries(tour_id,order_id,entry_type,amount,note,created_by)
      values(v_order.tour_id,p_order_id,'collection',round(p_collected_amount*100)::bigint,'Encaissement déclaré par le livreur',(select auth.uid()));
  else
    if v_order.status not in ('assigned','in_delivery') or nullif(trim(coalesce(p_reason,'')),'') is null then raise exception 'delivery_reason_required' using errcode = '22023'; end if;
    for v_item in select i.product_id,sum(i.quantity) quantity from public.order_items i where i.order_id=p_order_id and i.product_id is not null
      group by i.product_id order by i.product_id loop
      update public.stock_balances b set quantity_reserved=b.quantity_reserved-v_item.quantity,updated_at=now()
        where b.location='driver' and b.driver_id=v_order.assigned_driver_id and b.product_id=v_item.product_id and b.quantity_reserved>=v_item.quantity;
      if not found then raise exception 'reservation_state_invalid' using errcode = '23514'; end if;
      insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'release',v_item.quantity,trim(p_reason),(select auth.uid()));
    end loop;
    update public.orders o set status='not_delivered',non_delivery_reason=trim(p_reason),updated_at=now() where o.id=p_order_id;
  end if;
  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
    values(p_order_id,(select auth.uid()),p_status,v_order.status,p_status,jsonb_build_object('collected_amount_cents',case when p_collected_amount is null then null else round(p_collected_amount*100)::bigint end,'reason',p_reason,'comment',coalesce(p_reason,'')));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'order_status_changed','order',p_order_id::text,to_jsonb(v_order),jsonb_build_object('status',p_status,'collected_amount_cents',case when p_collected_amount is null then null else round(p_collected_amount*100)::bigint end,'reason',p_reason));
  insert into public.sync_actions(actor_id,action_id,entity_id,action,result)
    values((select auth.uid()),p_action_id,p_order_id,p_status,jsonb_build_object('order_id',p_order_id,'status',p_status));
  return jsonb_build_object('order_id',p_order_id,'status',p_status);
end;
$$;

create or replace function public.restock_driver(p_driver_id uuid,p_product_id uuid,p_quantity numeric,p_note text default '')
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_central public.stock_balances%rowtype; v_driver public.stock_balances%rowtype;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_quantity is null or p_quantity<=0 then raise exception 'positive_quantity_required' using errcode='22023'; end if;
  if not exists(select 1 from public.profiles p where p.id=p_driver_id and p.role='driver' and p.active) then raise exception 'active_driver_required' using errcode='22023'; end if;
  insert into public.stock_balances(location,product_id,quantity_on_hand) values('central',p_product_id,0)
    on conflict (product_id) where location='central' do nothing;
  select * into v_central from public.stock_balances b where b.location='central' and b.product_id=p_product_id for update;
  if not found or v_central.quantity_on_hand<p_quantity then raise exception 'insufficient_central_stock' using errcode='23514'; end if;
  update public.stock_balances b set quantity_on_hand=b.quantity_on_hand-p_quantity,updated_at=now() where b.id=v_central.id;
  insert into public.stock_balances(location,driver_id,product_id,quantity_on_hand) values('driver',p_driver_id,p_product_id,p_quantity)
    on conflict (driver_id,product_id) where location='driver' do update set quantity_on_hand=public.stock_balances.quantity_on_hand+excluded.quantity_on_hand,updated_at=now();
  insert into public.stock_movements(product_id,driver_id,movement_type,quantity,note,created_by)
    values(p_product_id,p_driver_id,'replenishment',p_quantity,coalesce(p_note,''),(select auth.uid()));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'stock_restocked','product',p_product_id::text,jsonb_build_object('driver_id',p_driver_id,'quantity',p_quantity));
end;
$$;

create or replace function public.return_driver_stock(p_driver_id uuid,p_product_id uuid,p_quantity numeric,p_note text default '')
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_driver public.stock_balances%rowtype; v_central public.stock_balances%rowtype;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_quantity is null or p_quantity<=0 then raise exception 'positive_quantity_required' using errcode='22023'; end if;
  insert into public.stock_balances(location,product_id,quantity_on_hand) values('central',p_product_id,0)
    on conflict (product_id) where location='central' do nothing;
  select * into v_central from public.stock_balances b where b.location='central' and b.product_id=p_product_id for update;
  select * into v_driver from public.stock_balances b where b.location='driver' and b.driver_id=p_driver_id and b.product_id=p_product_id for update;
  if not found or v_driver.quantity_on_hand-v_driver.quantity_reserved<p_quantity then raise exception 'insufficient_available_driver_stock' using errcode='23514'; end if;
  update public.stock_balances b set quantity_on_hand=b.quantity_on_hand-p_quantity,updated_at=now() where b.id=v_driver.id;
  update public.stock_balances b set quantity_on_hand=b.quantity_on_hand+p_quantity,updated_at=now() where b.id=v_central.id;
  insert into public.stock_movements(product_id,driver_id,movement_type,quantity,note,created_by)
    values(p_product_id,p_driver_id,'return',p_quantity,coalesce(p_note,''),(select auth.uid()));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'stock_returned','product',p_product_id::text,jsonb_build_object('driver_id',p_driver_id,'quantity',p_quantity));
end;
$$;

create or replace function public.submit_tour_closure(p_tour_id uuid,p_actual_cash numeric,p_note text default '')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_tour public.tours%rowtype; v_closure public.tour_closures%rowtype; v_expected numeric; v_closure_id uuid;
begin
  if not (select public.is_active_user()) or (select auth.uid()) is null then raise exception 'active_user_required' using errcode='42501'; end if;
  if p_actual_cash is null or p_actual_cash<0 then raise exception 'invalid_actual_cash' using errcode='22023'; end if;
  select * into v_tour from public.tours t where t.id=p_tour_id for update;
  if not found or v_tour.driver_id is distinct from (select auth.uid()) or v_tour.status<>'in_progress' then raise exception 'tour_not_closable' using errcode='42501'; end if;
  if exists(select 1 from public.orders o where o.tour_id=p_tour_id and o.status in ('assigned','in_delivery')) then
    raise exception 'unfinished_tour_orders' using errcode='23514';
  end if;
  select coalesce(sum(case when c.entry_type in ('collection','adjustment') then c.amount else -abs(c.amount) end),0)::bigint
    into v_expected from public.cash_entries c where c.tour_id=p_tour_id;
  select * into v_closure from public.tour_closures c where c.tour_id=p_tour_id for update;
  if found then
    if v_closure.status<>'rejected' then raise exception 'closure_already_submitted' using errcode='23505'; end if;
    update public.tour_closures c set expected_cash=v_expected,actual_cash=round(p_actual_cash*100)::bigint,driver_note=coalesce(p_note,''),
      status='submitted',submitted_at=now(),reviewer_note='',reviewed_by=null,reviewed_at=null
      where c.id=v_closure.id returning id into v_closure_id;
  else
    insert into public.tour_closures(tour_id,driver_id,expected_cash,actual_cash,driver_note)
      values(p_tour_id,(select auth.uid()),v_expected,round(p_actual_cash*100)::bigint,coalesce(p_note,'')) returning id into v_closure_id;
  end if;
  update public.tours t set status='submitted',closed_at=now(),updated_at=now() where t.id=p_tour_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'tour_closure_submitted','tour_closure',v_closure_id::text,
      case when v_closure.id is null then null else to_jsonb(v_closure) end,
      jsonb_build_object('tour_id',p_tour_id,'expected_cash_cents',v_expected,'actual_cash_cents',round(p_actual_cash*100)::bigint,'driver_note',coalesce(p_note,'')));
  return v_closure_id;
end;
$$;

create or replace function public.review_tour_closure(p_closure_id uuid,p_approved boolean,p_note text default '')
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_closure public.tour_closures%rowtype;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_approved is null then raise exception 'review_decision_required' using errcode='22023'; end if;
  select * into v_closure from public.tour_closures c where c.id=p_closure_id for update;
  if not found or v_closure.status<>'submitted' then raise exception 'closure_not_reviewable' using errcode='22023'; end if;
  update public.tour_closures c set status=case when p_approved then 'approved' else 'rejected' end,
    reviewer_note=coalesce(p_note,''),reviewed_by=(select auth.uid()),reviewed_at=now() where c.id=p_closure_id;
  update public.tours t set status=case when p_approved then 'closed' else 'in_progress' end,
    closed_at=case when p_approved then t.closed_at else null end,updated_at=now() where t.id=v_closure.tour_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'tour_closure_reviewed','tour_closure',p_closure_id::text,to_jsonb(v_closure),jsonb_build_object('approved',p_approved,'note',coalesce(p_note,'')));
end;
$$;

revoke all on function public.create_tour(uuid) from public,anon;
revoke all on function public.start_tour(uuid) from public,anon;
revoke all on function public.create_order_with_items(text,text,text,numeric,jsonb) from public,anon;
revoke all on function public.assign_order(uuid,uuid,uuid) from public,anon;
revoke all on function public.cancel_order(uuid,text) from public,anon;
revoke all on function public.record_order_outcome(uuid,text,numeric,text,uuid) from public,anon;
revoke all on function public.restock_driver(uuid,uuid,numeric,text) from public,anon;
revoke all on function public.return_driver_stock(uuid,uuid,numeric,text) from public,anon;
revoke all on function public.submit_tour_closure(uuid,numeric,text) from public,anon;
revoke all on function public.review_tour_closure(uuid,boolean,text) from public,anon;
grant execute on function public.create_tour(uuid) to authenticated;
grant execute on function public.start_tour(uuid) to authenticated;
grant execute on function public.create_order_with_items(text,text,text,numeric,jsonb) to authenticated;
grant execute on function public.assign_order(uuid,uuid,uuid) to authenticated;
grant execute on function public.cancel_order(uuid,text) to authenticated;
grant execute on function public.record_order_outcome(uuid,text,numeric,text,uuid) to authenticated;
grant execute on function public.restock_driver(uuid,uuid,numeric,text) to authenticated;
grant execute on function public.return_driver_stock(uuid,uuid,numeric,text) to authenticated;
grant execute on function public.submit_tour_closure(uuid,numeric,text) to authenticated;
grant execute on function public.review_tour_closure(uuid,boolean,text) to authenticated;

-- Les événements sont publiés pour permettre aux tableaux de se resynchroniser.
alter table public.orders replica identity full;
alter table public.products replica identity full;
alter table public.stock_balances replica identity full;
alter table public.tours replica identity full;
alter table public.tour_closures replica identity full;
do $$ begin alter publication supabase_realtime add table public.orders; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.products; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.stock_balances; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.tours; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.tour_closures; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.order_events; exception when duplicate_object then null; end $$;
