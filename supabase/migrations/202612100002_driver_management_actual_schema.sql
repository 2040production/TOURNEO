-- TOURNEO V3 - Gestion livreurs compatible avec le schéma multi-boutique existant.
-- Migration additive : ne modifie ni profiles, ni shop_members, ni orders,
-- delivery_routes, delivery_stops ou inventory.

create table if not exists public.driver_stock_balances (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null,
  driver_id uuid not null,
  product_id uuid not null,
  quantity_on_hand numeric(12,3) not null default 0 check (quantity_on_hand >= 0),
  quantity_reserved numeric(12,3) not null default 0 check (quantity_reserved >= 0 and quantity_reserved <= quantity_on_hand),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint driver_stock_member_fk foreign key (shop_id, driver_id)
    references public.shop_members(shop_id, user_id) on delete restrict,
  constraint driver_stock_product_fk foreign key (product_id, shop_id)
    references public.products(id, shop_id) on delete restrict,
  constraint driver_stock_unique unique (shop_id, driver_id, product_id)
);

create table if not exists public.driver_stock_movements (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null,
  driver_id uuid not null,
  product_id uuid not null,
  movement_type text not null check (movement_type in ('transfer_in','return_to_shop','adjustment')),
  quantity numeric(12,3) not null check (quantity > 0),
  note text not null default '',
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  constraint driver_stock_movement_member_fk foreign key (shop_id, driver_id)
    references public.shop_members(shop_id, user_id) on delete restrict,
  constraint driver_stock_movement_product_fk foreign key (product_id, shop_id)
    references public.products(id, shop_id) on delete restrict
);

create table if not exists public.driver_cash_entries (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null,
  driver_id uuid not null,
  route_id uuid references public.delivery_routes(id) on delete set null,
  stop_id uuid unique references public.delivery_stops(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  entry_type text not null check (entry_type in ('collection','remittance','expense','adjustment','refund')),
  amount numeric(12,2) not null,
  note text not null default '',
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  constraint driver_cash_member_fk foreign key (shop_id, driver_id)
    references public.shop_members(shop_id, user_id) on delete restrict,
  constraint driver_cash_amount_check check (
    (entry_type = 'collection' and amount >= 0) or
    (entry_type = 'refund' and amount <= 0) or
    (entry_type in ('remittance','expense') and amount <= 0) or
    (entry_type = 'adjustment' and amount <> 0)
  )
);

create table if not exists public.driver_cash_closures (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null,
  driver_id uuid not null,
  route_id uuid not null unique references public.delivery_routes(id) on delete restrict,
  expected_cash numeric(12,2) not null,
  actual_cash numeric(12,2) not null check (actual_cash >= 0),
  variance numeric(12,2) generated always as (actual_cash - expected_cash) stored,
  status text not null default 'submitted' check (status in ('submitted','approved','rejected')),
  driver_note text not null default '',
  reviewer_note text not null default '',
  submitted_at timestamptz not null default now(),
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  constraint driver_cash_closure_member_fk foreign key (shop_id, driver_id)
    references public.shop_members(shop_id, user_id) on delete restrict
);

create index if not exists driver_stock_balances_driver_idx
  on public.driver_stock_balances(shop_id, driver_id);
create index if not exists driver_stock_movements_driver_date_idx
  on public.driver_stock_movements(shop_id, driver_id, created_at desc);
create index if not exists driver_cash_entries_driver_date_idx
  on public.driver_cash_entries(shop_id, driver_id, created_at desc);
create index if not exists driver_cash_entries_route_idx
  on public.driver_cash_entries(route_id, created_at desc);
create index if not exists driver_cash_closures_driver_date_idx
  on public.driver_cash_closures(shop_id, driver_id, submitted_at desc);

alter table public.driver_stock_balances enable row level security;
alter table public.driver_stock_movements enable row level security;
alter table public.driver_cash_entries enable row level security;
alter table public.driver_cash_closures enable row level security;

-- Lecture limitée au livreur concerné et aux responsables actifs de sa boutique.
drop policy if exists driver_stock_balances_read on public.driver_stock_balances;
create policy driver_stock_balances_read on public.driver_stock_balances
for select to authenticated using (
  (driver_id = (select auth.uid()) and public.has_active_shop_role(shop_id, array['driver']))
  or public.has_active_shop_role(shop_id, array['owner','admin','manager'])
);
drop policy if exists driver_stock_movements_read on public.driver_stock_movements;
create policy driver_stock_movements_read on public.driver_stock_movements
for select to authenticated using (
  (driver_id = (select auth.uid()) and public.has_active_shop_role(shop_id, array['driver']))
  or public.has_active_shop_role(shop_id, array['owner','admin','manager'])
);
drop policy if exists driver_cash_entries_read on public.driver_cash_entries;
create policy driver_cash_entries_read on public.driver_cash_entries
for select to authenticated using (
  (driver_id = (select auth.uid()) and public.has_active_shop_role(shop_id, array['driver']))
  or public.has_active_shop_role(shop_id, array['owner','admin','manager'])
);
drop policy if exists driver_cash_closures_read on public.driver_cash_closures;
create policy driver_cash_closures_read on public.driver_cash_closures
for select to authenticated using (
  (driver_id = (select auth.uid()) and public.has_active_shop_role(shop_id, array['driver']))
  or public.has_active_shop_role(shop_id, array['owner','admin','manager'])
);

-- Aucune écriture directe depuis le navigateur : seules les RPC ci-dessous écrivent.
revoke insert, update, delete on public.driver_stock_balances from anon, authenticated;
revoke insert, update, delete on public.driver_stock_movements from anon, authenticated;
revoke insert, update, delete on public.driver_cash_entries from anon, authenticated;
revoke insert, update, delete on public.driver_cash_closures from anon, authenticated;
grant select on public.driver_stock_balances, public.driver_stock_movements,
  public.driver_cash_entries, public.driver_cash_closures to authenticated;

create or replace function public.admin_transfer_stock_to_driver(
  p_shop_id uuid, p_driver_id uuid, p_product_id uuid, p_quantity numeric, p_note text default ''
) returns void language plpgsql security definer set search_path = '' as $$
declare v_inventory public.inventory%rowtype;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'positive_quantity_required' using errcode='22023'; end if;
  if not public.has_active_shop_role(p_shop_id, array['owner','admin','manager']) then raise exception 'admin_required' using errcode='42501'; end if;
  if not exists (select 1 from public.shop_members sm where sm.shop_id=p_shop_id and sm.user_id=p_driver_id and sm.role='driver' and sm.is_active) then
    raise exception 'active_driver_required' using errcode='22023';
  end if;
  select * into v_inventory from public.inventory i where i.shop_id=p_shop_id and i.product_id=p_product_id for update;
  if not found or v_inventory.quantity < p_quantity then raise exception 'insufficient_shop_stock' using errcode='23514'; end if;
  update public.inventory set quantity=quantity-p_quantity, updated_at=now()
    where shop_id=p_shop_id and product_id=p_product_id;
  insert into public.driver_stock_balances(shop_id,driver_id,product_id,quantity_on_hand)
  values(p_shop_id,p_driver_id,p_product_id,p_quantity)
  on conflict (shop_id,driver_id,product_id) do update
    set quantity_on_hand=public.driver_stock_balances.quantity_on_hand+excluded.quantity_on_hand, updated_at=now();
  insert into public.driver_stock_movements(shop_id,driver_id,product_id,movement_type,quantity,note,created_by)
  values(p_shop_id,p_driver_id,p_product_id,'transfer_in',p_quantity,coalesce(p_note,''),(select auth.uid()));
end; $$;

create or replace function public.admin_return_driver_stock(
  p_shop_id uuid, p_driver_id uuid, p_product_id uuid, p_quantity numeric, p_note text default ''
) returns void language plpgsql security definer set search_path = '' as $$
declare v_balance public.driver_stock_balances%rowtype;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'positive_quantity_required' using errcode='22023'; end if;
  if not public.has_active_shop_role(p_shop_id, array['owner','admin','manager']) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into v_balance from public.driver_stock_balances b
    where b.shop_id=p_shop_id and b.driver_id=p_driver_id and b.product_id=p_product_id for update;
  if not found or (v_balance.quantity_on_hand-v_balance.quantity_reserved) < p_quantity then
    raise exception 'insufficient_driver_stock' using errcode='23514';
  end if;
  update public.driver_stock_balances set quantity_on_hand=quantity_on_hand-p_quantity, updated_at=now() where id=v_balance.id;
  update public.inventory set quantity=quantity+p_quantity, updated_at=now()
    where shop_id=p_shop_id and product_id=p_product_id;
  if not found then
    insert into public.inventory(shop_id,product_id,quantity) values(p_shop_id,p_product_id,p_quantity);
  end if;
  insert into public.driver_stock_movements(shop_id,driver_id,product_id,movement_type,quantity,note,created_by)
  values(p_shop_id,p_driver_id,p_product_id,'return_to_shop',p_quantity,coalesce(p_note,''),(select auth.uid()));
end; $$;

-- Appel transactionnel de la fonction de livraison déjà présente : si l'écriture de caisse échoue,
-- le changement de statut est annulé dans la même transaction.
create or replace function public.complete_driver_delivery(
  p_route_id uuid, p_stop_id uuid, p_collected_amount numeric, p_note text default ''
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_route public.delivery_routes%rowtype; v_stop public.delivery_stops%rowtype;
begin
  if p_collected_amount is null or p_collected_amount < 0 then raise exception 'invalid_collected_amount' using errcode='22023'; end if;
  select * into v_route from public.delivery_routes where id=p_route_id for update;
  if not found or v_route.driver_id is distinct from (select auth.uid())
    or not public.has_active_shop_role(v_route.shop_id,array['driver']) then
    raise exception 'route_not_owned' using errcode='42501';
  end if;
  select * into v_stop from public.delivery_stops where id=p_stop_id and route_id=p_route_id for update;
  if not found then raise exception 'stop_not_found' using errcode='22023'; end if;
  perform public.perform_delivery_action('delivered',p_route_id,p_stop_id,p_note);
  insert into public.driver_cash_entries(shop_id,driver_id,route_id,stop_id,order_id,entry_type,amount,note,created_by)
  values(v_route.shop_id,v_route.driver_id,p_route_id,p_stop_id,v_stop.order_id,'collection',p_collected_amount,coalesce(p_note,''),(select auth.uid()));
  return jsonb_build_object('success',true,'stop_id',p_stop_id,'collected_amount',p_collected_amount);
end; $$;

create or replace function public.submit_driver_cash_closure(
  p_route_id uuid, p_actual_cash numeric, p_note text default ''
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_route public.delivery_routes%rowtype; v_expected numeric(12,2); v_id uuid; v_existing public.driver_cash_closures%rowtype;
begin
  if p_actual_cash is null or p_actual_cash < 0 then raise exception 'invalid_actual_cash' using errcode='22023'; end if;
  select * into v_route from public.delivery_routes where id=p_route_id for update;
  if not found or v_route.driver_id is distinct from (select auth.uid())
    or not public.has_active_shop_role(v_route.shop_id,array['driver']) then raise exception 'route_not_owned' using errcode='42501'; end if;
  if v_route.status <> 'completed' then raise exception 'route_not_completed' using errcode='22023'; end if;
  select coalesce(sum(amount),0)::numeric(12,2) into v_expected from public.driver_cash_entries where route_id=p_route_id;
  select * into v_existing from public.driver_cash_closures where route_id=p_route_id for update;
  if found then
    if v_existing.status <> 'rejected' then raise exception 'closure_already_submitted' using errcode='23505'; end if;
    update public.driver_cash_closures set expected_cash=v_expected,actual_cash=p_actual_cash,status='submitted',
      driver_note=coalesce(p_note,''),reviewer_note='',submitted_at=now(),reviewed_by=null,reviewed_at=null
      where id=v_existing.id returning id into v_id;
  else
    insert into public.driver_cash_closures(shop_id,driver_id,route_id,expected_cash,actual_cash,driver_note)
    values(v_route.shop_id,v_route.driver_id,p_route_id,v_expected,p_actual_cash,coalesce(p_note,''))
    returning id into v_id;
  end if;
  return v_id;
end; $$;

create or replace function public.admin_review_driver_cash_closure(
  p_closure_id uuid, p_approved boolean, p_note text default ''
) returns void language plpgsql security definer set search_path = '' as $$
declare v_closure public.driver_cash_closures%rowtype;
begin
  select * into v_closure from public.driver_cash_closures where id=p_closure_id for update;
  if not found or not public.has_active_shop_role(v_closure.shop_id,array['owner','admin','manager']) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if v_closure.status <> 'submitted' then raise exception 'closure_already_reviewed' using errcode='22023'; end if;
  update public.driver_cash_closures set status=case when p_approved then 'approved' else 'rejected' end,
    reviewer_note=coalesce(p_note,''),reviewed_by=(select auth.uid()),reviewed_at=now() where id=p_closure_id;
end; $$;

revoke all on function public.admin_transfer_stock_to_driver(uuid,uuid,uuid,numeric,text) from public, anon;
revoke all on function public.admin_return_driver_stock(uuid,uuid,uuid,numeric,text) from public, anon;
revoke all on function public.complete_driver_delivery(uuid,uuid,numeric,text) from public, anon;
revoke all on function public.submit_driver_cash_closure(uuid,numeric,text) from public, anon;
revoke all on function public.admin_review_driver_cash_closure(uuid,boolean,text) from public, anon;
grant execute on function public.admin_transfer_stock_to_driver(uuid,uuid,uuid,numeric,text) to authenticated;
grant execute on function public.admin_return_driver_stock(uuid,uuid,uuid,numeric,text) to authenticated;
grant execute on function public.complete_driver_delivery(uuid,uuid,numeric,text) to authenticated;
grant execute on function public.submit_driver_cash_closure(uuid,numeric,text) to authenticated;
grant execute on function public.admin_review_driver_cash_closure(uuid,boolean,text) to authenticated;

-- Ajouter uniquement les nouvelles tables à la publication Realtime.
do $$
declare t text;
begin
  foreach t in array array['driver_stock_balances','driver_stock_movements','driver_cash_entries','driver_cash_closures'] loop
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I',t);
    end if;
  end loop;
end $$;

create or replace function public.admin_add_driver_cash_entry(
  p_shop_id uuid, p_driver_id uuid, p_route_id uuid, p_entry_type text,
  p_amount numeric, p_note text default ''
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_route public.delivery_routes%rowtype; v_amount numeric(12,2); v_id uuid;
begin
  if not public.has_active_shop_role(p_shop_id,array['owner','admin','manager']) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_entry_type not in ('remittance','expense','adjustment','refund') then raise exception 'invalid_cash_entry_type' using errcode='22023'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'positive_amount_required' using errcode='22023'; end if;
  if not exists(select 1 from public.shop_members sm where sm.shop_id=p_shop_id and sm.user_id=p_driver_id and sm.role='driver') then raise exception 'driver_not_found' using errcode='22023'; end if;
  if p_route_id is not null then
    select * into v_route from public.delivery_routes where id=p_route_id and shop_id=p_shop_id and driver_id=p_driver_id;
    if not found then raise exception 'route_not_found' using errcode='22023'; end if;
  end if;
  v_amount := case when p_entry_type='adjustment' then p_amount else -p_amount end;
  insert into public.driver_cash_entries(shop_id,driver_id,route_id,entry_type,amount,note,created_by)
  values(p_shop_id,p_driver_id,p_route_id,p_entry_type,v_amount,coalesce(p_note,''),(select auth.uid()))
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.admin_add_driver_cash_entry(uuid,uuid,uuid,text,numeric,text) from public, anon;
grant execute on function public.admin_add_driver_cash_entry(uuid,uuid,uuid,text,numeric,text) to authenticated;

-- Publication explicite d'une tournée préparée : le livreur ne voit que les tournées affectées.
create or replace function public.admin_publish_delivery_route(p_route_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_route public.delivery_routes%rowtype;
begin
  select * into v_route from public.delivery_routes where id=p_route_id for update;
  if not found or not public.has_active_shop_role(v_route.shop_id,array['owner','admin','manager']) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if v_route.status <> 'draft' then raise exception 'route_not_draft' using errcode='22023'; end if;
  if not exists(select 1 from public.delivery_stops where route_id=p_route_id and status='assigned') then
    raise exception 'route_has_no_stops' using errcode='22023';
  end if;
  if not public.can_assign_delivery_driver(v_route.shop_id,v_route.driver_id) then
    raise exception 'active_driver_required' using errcode='42501';
  end if;
  update public.delivery_routes set status='assigned',updated_at=now() where id=p_route_id;
  insert into public.delivery_events(route_id,actor_id,event_type,details)
  values(p_route_id,(select auth.uid()),'route_assigned',jsonb_build_object('driver_id',v_route.driver_id));
end; $$;
revoke all on function public.admin_publish_delivery_route(uuid) from public, anon;
grant execute on function public.admin_publish_delivery_route(uuid) to authenticated;

-- Même contrat que la fonction existante, avec activation automatique du prochain arrêt.
create or replace function public.perform_delivery_action(
  p_action text, p_route_id uuid, p_stop_id uuid default null, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_route public.delivery_routes%rowtype;
  v_stop public.delivery_stops%rowtype;
  v_user_id uuid := (select auth.uid());
  v_note text := nullif(btrim(p_note),'');
  v_first_stop_id uuid;
  v_next_stop_id uuid;
  v_event text;
begin
  if p_action not in ('start','delivered','problem','finish') then raise exception 'Action de tournée non autorisée.'; end if;
  select * into v_route from public.delivery_routes where id=p_route_id for update;
  if not found or v_route.driver_id is distinct from v_user_id
    or not public.has_active_shop_role(v_route.shop_id,array['driver']) then
    raise exception 'Tournée indisponible pour ce compte.';
  end if;
  if p_action='start' then
    if v_route.status<>'assigned' then raise exception 'Cette tournée ne peut pas démarrer.'; end if;
    select id into v_first_stop_id from public.delivery_stops where route_id=p_route_id and status='assigned' order by stop_order limit 1 for update;
    if v_first_stop_id is null then raise exception 'Cette tournée ne contient aucun arrêt à livrer.'; end if;
    update public.delivery_routes set status='in_progress',started_at=now(),updated_at=now() where id=p_route_id;
    update public.delivery_stops set status='in_progress',updated_at=now() where id=v_first_stop_id;
    insert into public.delivery_events(route_id,stop_id,actor_id,event_type) values(p_route_id,v_first_stop_id,v_user_id,'route_started');
    return jsonb_build_object('success',true);
  end if;
  if p_action='finish' then
    if v_route.status<>'in_progress' then raise exception 'Cette tournée n''est pas en cours.'; end if;
    if exists(select 1 from public.delivery_stops s where s.route_id=p_route_id and s.status not in ('delivered','problem','removed')) then
      raise exception 'Traite chaque arrêt avant de terminer la tournée.';
    end if;
    update public.delivery_routes set status='completed',completed_at=now(),updated_at=now() where id=p_route_id;
    update public.driver_locations set sharing_enabled=false,updated_at=now() where shop_id=v_route.shop_id and driver_id=v_user_id;
    insert into public.delivery_events(route_id,actor_id,event_type) values(p_route_id,v_user_id,'route_completed');
    return jsonb_build_object('success',true);
  end if;
  if v_route.status<>'in_progress' or p_stop_id is null then raise exception 'Aucun arrêt actif à mettre à jour.'; end if;
  select * into v_stop from public.delivery_stops where id=p_stop_id and route_id=p_route_id for update;
  if not found or v_stop.status not in ('assigned','in_progress') then raise exception 'Cet arrêt ne fait pas partie de ta tournée active.'; end if;
  if exists(select 1 from public.delivery_stops previous_stop where previous_stop.route_id=p_route_id
    and previous_stop.stop_order<v_stop.stop_order and previous_stop.status not in ('delivered','problem','removed')) then
    raise exception 'Termine d''abord l''arrêt précédent.';
  end if;
  if p_action='problem' and v_note is null then raise exception 'Ajoute une explication pour signaler le problème.'; end if;
  v_event := case when p_action='delivered' then 'stop_delivered' else 'stop_problem' end;
  update public.delivery_stops set status=p_action,
    problem_note=case when p_action='problem' then v_note else null end,
    delivered_at=case when p_action='delivered' then now() else null end,
    updated_at=now() where id=p_stop_id;
  insert into public.delivery_events(route_id,stop_id,actor_id,event_type,details)
    values(p_route_id,p_stop_id,v_user_id,v_event,jsonb_build_object('note',v_note));
  select id into v_next_stop_id from public.delivery_stops where route_id=p_route_id and status='assigned'
    order by stop_order limit 1 for update;
  if v_next_stop_id is not null then
    update public.delivery_stops set status='in_progress',updated_at=now() where id=v_next_stop_id;
  end if;
  return jsonb_build_object('success',true,'next_stop_id',v_next_stop_id);
end; $$;
revoke all on function public.perform_delivery_action(text,uuid,uuid,text) from public, anon;
grant execute on function public.perform_delivery_action(text,uuid,uuid,text) to authenticated;

create or replace function public.admin_create_and_publish_delivery_route(
  p_shop_id uuid, p_driver_id uuid, p_start_point jsonb, p_return_to_start boolean,
  p_departure_at timestamptz, p_order_ids uuid[]
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_route_id uuid;
begin
  if not public.has_active_shop_role(p_shop_id,array['owner','admin','manager']) then raise exception 'admin_required' using errcode='42501'; end if;
  v_route_id := public.create_delivery_route(p_shop_id,p_driver_id,p_start_point,p_return_to_start,p_departure_at,p_order_ids);
  perform public.admin_publish_delivery_route(v_route_id);
  return v_route_id;
end; $$;
revoke all on function public.admin_create_and_publish_delivery_route(uuid,uuid,jsonb,boolean,timestamptz,uuid[]) from public, anon;
grant execute on function public.admin_create_and_publish_delivery_route(uuid,uuid,jsonb,boolean,timestamptz,uuid[]) to authenticated;

create or replace function public.get_driver_cash_balance(p_shop_id uuid, p_driver_id uuid)
returns numeric(12,2) language plpgsql stable security definer set search_path = '' as $$
declare v_balance numeric(12,2);
begin
  if (select auth.uid()) = p_driver_id then
    if not public.has_active_shop_role(p_shop_id,array['driver']) then raise exception 'driver_inactive' using errcode='42501'; end if;
  elsif not public.has_active_shop_role(p_shop_id,array['owner','admin','manager']) then
    raise exception 'cash_balance_forbidden' using errcode='42501';
  end if;
  if not exists(select 1 from public.shop_members sm where sm.shop_id=p_shop_id and sm.user_id=p_driver_id and sm.role='driver') then
    raise exception 'driver_not_found' using errcode='22023';
  end if;
  select coalesce(sum(amount),0)::numeric(12,2) into v_balance
  from public.driver_cash_entries where shop_id=p_shop_id and driver_id=p_driver_id;
  return v_balance;
end; $$;
revoke all on function public.get_driver_cash_balance(uuid,uuid) from public, anon;
grant execute on function public.get_driver_cash_balance(uuid,uuid) to authenticated;
