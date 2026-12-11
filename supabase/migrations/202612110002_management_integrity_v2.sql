-- TOURNEO V3 - fiabilisation des opérations de gestion.
-- À exécuter une seule fois après 202612110001_management_integrity.sql.
-- Cette migration ne supprime ni ne réécrit les mouvements de stock/caisse existants.
begin;

-- Pré-vérifications : arrêter proprement si le schéma ou les données ne permettent
-- pas d'appliquer les règles d'intégrité sans arbitrage humain.
do $$
declare
  v_duplicate_driver uuid;
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.products') is null
     or to_regclass('public.tours') is null
     or to_regclass('public.orders') is null
     or to_regclass('public.order_items') is null
     or to_regclass('public.stock_balances') is null
     or to_regclass('public.stock_movements') is null
     or to_regclass('public.cash_entries') is null
     or to_regclass('public.tour_closures') is null
     or to_regclass('public.audit_log') is null
     or to_regclass('public.order_events') is null
     or to_regclass('public.sync_actions') is null
     or to_regclass('public.driver_payroll_settings') is null
     or to_regclass('public.driver_payroll_entries') is null then
    raise exception 'SCHEMA_INCOMPATIBLE: tables TOURNEO V3 manquantes';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='source_system'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='collected_amount' and data_type='bigint'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='cash_entries' and column_name='order_id'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='cash_entries' and column_name='entry_type'
  ) then
    raise exception 'SCHEMA_INCOMPATIBLE: colonnes de suivi des commandes/encaissements manquantes';
  end if;

  select driver_id into v_duplicate_driver
  from public.tours
  where status in ('planned','in_progress','submitted')
  group by driver_id
  having count(*) > 1
  limit 1;

  if v_duplicate_driver is not null then
    raise exception 'DUPLICATE_OPEN_TOURS: le livreur % possède plusieurs tournées ouvertes ou en attente. Corriger ces tournées avant de relancer la migration.', v_duplicate_driver;
  end if;
end;
$$;

-- 1) Date réelle de livraison pour distinguer date de création et date de vente.
alter table public.orders
  add column if not exists delivered_at timestamptz;

-- Reconstituer uniquement les dates prouvées par un encaissement de livraison.
-- Les anciennes livraisons sans mouvement de caisse restent sans date plutôt que
-- de leur attribuer artificiellement leur date de création.
update public.orders o
set delivered_at = movements.first_collection_at
from (
  select order_id, min(created_at) as first_collection_at
  from public.cash_entries
  where order_id is not null and entry_type='collection'
  group by order_id
) movements
where o.id = movements.order_id
  and o.status='delivered'
  and o.delivered_at is null;

create index if not exists orders_delivered_at_idx
  on public.orders(delivered_at desc)
  where status='delivered' and delivered_at is not null;

-- 2) Une seule tournée planifiée/en cours/en attente de clôture par livreur.
create unique index if not exists tours_one_open_per_driver_uidx
  on public.tours(driver_id)
  where status in ('planned','in_progress','submitted');

create or replace function public.create_tour(p_driver_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tour_id uuid;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;

  -- Le verrou du profil sérialise deux créations concurrentes pour le même livreur.
  perform 1
  from public.profiles p
  where p.id=p_driver_id and p.role='driver' and p.active
  for update;
  if not found then
    raise exception 'active_driver_required' using errcode='22023';
  end if;

  if exists (
    select 1 from public.tours t
    where t.driver_id=p_driver_id
      and t.status in ('planned','in_progress','submitted')
  ) then
    raise exception 'driver_has_open_tour' using errcode='23505';
  end if;

  insert into public.tours(driver_id,status,created_by)
  values(p_driver_id,'planned',(select auth.uid()))
  returning id into v_tour_id;

  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
  values((select auth.uid()),'tour_created','tour',v_tour_id::text,jsonb_build_object('driver_id',p_driver_id));

  return v_tour_id;
end;
$$;
revoke all on function public.create_tour(uuid) from public,anon;
grant execute on function public.create_tour(uuid) to authenticated;

-- 3) Création produit + stock initial + journal dans une seule transaction.
create or replace function public.create_product_with_initial_stock(
  p_name text,
  p_unit text,
  p_initial_stock numeric default 0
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

  -- Évite deux créations quasi simultanées d'une même référence normalisée.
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

  if p_initial_stock > 0 then
    insert into public.stock_balances(location,product_id,quantity_on_hand)
    values('central',v_product_id,p_initial_stock);

    insert into public.stock_movements(product_id,movement_type,quantity,note,created_by)
    values(v_product_id,'adjustment',p_initial_stock,'Stock initial à la création du produit',(select auth.uid()));
  end if;

  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
  values((select auth.uid()),'product_created','product',v_product_id::text,
    jsonb_build_object('name',v_name,'unit',v_unit,'initial_stock',p_initial_stock));

  if p_initial_stock > 0 then
    insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'central_stock_received','product',v_product_id::text,
      jsonb_build_object('quantity',p_initial_stock,'note','Stock initial à la création du produit'));
  end if;

  return v_product_id;
end;
$$;
revoke all on function public.create_product_with_initial_stock(text,text,numeric) from public,anon;
grant execute on function public.create_product_with_initial_stock(text,text,numeric) to authenticated;

-- 4) Écrire la date de livraison dans la même transaction que le stock et la caisse.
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
    update public.orders o set status='delivered',collected_amount=round(p_collected_amount*100)::bigint,delivered_at=now(),updated_at=now() where o.id=p_order_id;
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
revoke all on function public.record_order_outcome(uuid,text,numeric,text,uuid) from public,anon;
grant execute on function public.record_order_outcome(uuid,text,numeric,text,uuid) to authenticated;

-- Résumé agrégé côté serveur : pas de limite PostgREST de 1 000 lignes.
-- Les jours sont interprétés dans le fuseau du commerce (France métropolitaine).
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
  ), sales as (
    select
      (o.delivered_at at time zone 'Europe/Paris')::date as sale_day,
      coalesce(sum(o.collected_amount),0)::bigint as amount_cents,
      count(*)::bigint as deliveries_count
    from public.orders o
    where o.source_system='tourneo'
      and o.status='delivered'
      and o.delivered_at is not null
      and o.delivered_at >= (v_start::timestamp at time zone 'Europe/Paris')
      and o.delivered_at < ((v_today + 1)::timestamp at time zone 'Europe/Paris')
    group by (o.delivered_at at time zone 'Europe/Paris')::date
  )
  select jsonb_build_object(
    'total_cents', coalesce((select sum(s.amount_cents)::bigint from sales s),0),
    'deliveries_count', coalesce((select sum(s.deliveries_count)::bigint from sales s),0),
    'days', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day',to_char(d.day,'YYYY-MM-DD'),
        'amount_cents',coalesce(s.amount_cents,0),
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

-- 5) Ne pas créer automatiquement une dette de rémunération de 2 000 €
-- pour chaque nouveau profil livreur. L'administrateur doit configurer le salaire.
drop trigger if exists profiles_initialize_driver_payroll on public.profiles;
alter table public.driver_payroll_settings
  alter column salary_per_period_cents drop default;
revoke all on function public.initialize_driver_payroll_settings() from public,anon,authenticated;

-- 6) Les tables métier sont consultables via RLS mais leurs écritures passent
-- par des fonctions transactionnelles SECURITY DEFINER / fonctions serveur.
-- Le service_role des Edge Functions n'est pas touché par ces révocations.
drop policy if exists profiles_admin_manage on public.profiles;
drop policy if exists products_admin_manage on public.products;
drop policy if exists tours_admin_manage on public.tours;
drop policy if exists orders_admin_manage on public.orders;
drop policy if exists order_items_admin_manage on public.order_items;
drop policy if exists stock_balances_admin_manage on public.stock_balances;
drop policy if exists stock_movements_admin_manage on public.stock_movements;
drop policy if exists cash_entries_admin_manage on public.cash_entries;
drop policy if exists tour_closures_admin_manage on public.tour_closures;

revoke insert,update,delete on
  public.profiles,
  public.products,
  public.tours,
  public.orders,
  public.order_items,
  public.stock_balances,
  public.stock_movements,
  public.cash_entries,
  public.tour_closures,
  public.audit_log
from anon,authenticated;

grant select on
  public.profiles,
  public.products,
  public.tours,
  public.orders,
  public.order_items,
  public.stock_balances,
  public.stock_movements,
  public.cash_entries,
  public.tour_closures,
  public.audit_log
 to authenticated;

-- La séquence des numéros de commande n'est plus consommée directement par le navigateur.
revoke usage,select,update on sequence public.orders_order_number_seq from anon,authenticated;

notify pgrst, 'reload schema';
commit;
