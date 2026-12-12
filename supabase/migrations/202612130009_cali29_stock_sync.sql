begin;

-- Le catalogue CALI29 est la référence des libellés. Les UUID des produits
-- TOURNEO restent inchangés afin de préserver stocks et mouvements existants.
create table if not exists public.cali29_product_mappings (
  source_name_key text not null,
  source_unit_key text not null,
  source_name text not null,
  source_unit text not null,
  product_id uuid not null references public.products(id) on delete restrict,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  primary key (source_name_key, source_unit_key)
);

alter table public.cali29_product_mappings enable row level security;
revoke all on public.cali29_product_mappings from public, anon;
grant select on public.cali29_product_mappings to authenticated;
drop policy if exists cali29_product_mappings_admin_read on public.cali29_product_mappings;
create policy cali29_product_mappings_admin_read on public.cali29_product_mappings
  for select to authenticated using ((select public.is_admin()));

-- Renommer les références TOURNEO avec les noms exacts du catalogue CALI29.
-- Les UUID ne changent pas, donc l'historique de stock reste attaché au produit.
do $$
begin
  if exists(select 1 from public.products where lower(name)='lemon mint 180-390u (golden farms)' and unit='G') then
    raise exception 'canonical_product_conflict_lemon_mint';
  end if;
  if exists(select 1 from public.products where lower(name)='ice cream cake 73-160u (farm hash)' and unit='G') then
    raise exception 'canonical_product_conflict_ice_cream';
  end if;
  update public.products set name='Lemon Mint 180-390u (Golden Farms)',updated_at=now()
    where lower(name)='lemon mint 180u' and unit='G';
  update public.products set name='Ice Cream Cake 73-160u (Farm hash)',updated_at=now()
    where lower(name)='ice cream 73u' and unit='G';
  insert into public.products(name,unit,default_price,active)
    values('Cherry Slush','G',0,true)
    on conflict(name,unit) do nothing;
  if not exists(select 1 from public.products where lower(name)='zip' and unit='G' and active)
    or not exists(select 1 from public.products where lower(name)='lemon mint 180-390u (golden farms)' and unit='G' and active)
    or not exists(select 1 from public.products where lower(name)='ice cream cake 73-160u (farm hash)' and unit='G' and active)
    or not exists(select 1 from public.products where lower(name)='diamond og' and unit='G' and active)
    or not exists(select 1 from public.products where lower(name)='cherry slush' and unit='G' and active) then
    raise exception 'cali29_canonical_products_missing';
  end if;
end $$;

insert into public.cali29_product_mappings(source_name_key,source_unit_key,source_name,source_unit,product_id)
select lower(a.source_name),'*',a.source_name,'*',p.id
from (values
  ('Zip','Zip'),
  ('Lemon Mint 180-390u (Golden Farms)','Lemon Mint 180-390u (Golden Farms)'),
  ('Lemon Mint','Lemon Mint 180-390u (Golden Farms)'),
  ('Lemon Mint 180u','Lemon Mint 180-390u (Golden Farms)'),
  ('180u','Lemon Mint 180-390u (Golden Farms)'),
  ('Ice Cream Cake 73-160u (Farm hash)','Ice Cream Cake 73-160u (Farm hash)'),
  ('Ice Cream','Ice Cream Cake 73-160u (Farm hash)'),
  ('Ice cream 73u','Ice Cream Cake 73-160u (Farm hash)'),
  ('Icream','Ice Cream Cake 73-160u (Farm hash)'),
  ('Icream 73u','Ice Cream Cake 73-160u (Farm hash)'),
  ('Diamond OG','Diamond OG'),
  ('Cherry Slush','Cherry Slush'),
  ('Cherry Sluch','Cherry Slush'),
  ('Slush','Cherry Slush'),
  ('Mousseux','Mousseux')
) as a(source_name,canonical_name)
join public.products p on lower(p.name)=lower(a.canonical_name) and p.unit='G'
on conflict(source_name_key,source_unit_key) do update set
  source_name=excluded.source_name,product_id=excluded.product_id,updated_at=now();

create or replace function public.cali29_stock_quantity(p_item jsonb)
returns numeric language plpgsql immutable set search_path = '' as $$
declare
  v_stock numeric;
  v_quantity numeric;
  v_gram text;
begin
  v_stock:=nullif(p_item->>'stock_quantity','')::numeric;
  if v_stock is not null and v_stock>0 then return v_stock; end if;
  v_quantity:=nullif(p_item->>'quantity','')::numeric;
  if v_quantity is null or v_quantity<=0 then raise exception 'invalid_cali29_quantity'; end if;
  v_gram:=substring(coalesce(p_item->>'unit','') from '([0-9]+([.,][0-9]+)?)\s*g\s*$');
  if v_gram is not null then return v_quantity*replace(v_gram,',','.')::numeric; end if;
  return v_quantity;
end;
$$;
revoke all on function public.cali29_stock_quantity(jsonb) from public,anon,authenticated;

create or replace function public.cali29_product_id(p_source_name text)
returns uuid language sql stable set search_path = '' as $$
  select m.product_id from public.cali29_product_mappings m
  where m.source_name_key=lower(btrim(regexp_replace(coalesce(p_source_name,''),'\s+',' ','g')))
    and m.source_unit_key='*'
  limit 1
$$;
revoke all on function public.cali29_product_id(text) from public,anon,authenticated;

create or replace function public.assign_cali29_order_to_tour(p_cali29_order_id uuid,p_tour_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cali public.cali29_confirmed_orders%rowtype;
  v_tour public.tours%rowtype;
  v_existing public.orders%rowtype;
  v_order_id uuid;
  v_driver_name text;
  v_count integer;
  v_address text;
  v_item record;
  v_balance public.stock_balances%rowtype;
  v_open_reserved numeric;
  v_missing_name text;
  v_missing_unit text;
  v_same_assignment boolean := false;
  v_cali_stock boolean := true;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into v_cali from public.cali29_confirmed_orders where id=p_cali29_order_id for update;
  if not found or v_cali.workflow_status not in ('validated','assigned','not_delivered') then
    raise exception 'cali29_order_not_assignable' using errcode='23514';
  end if;
  if jsonb_typeof(v_cali.items)<>'array' or jsonb_array_length(v_cali.items)=0 then
    raise exception 'cali29_order_items_missing' using errcode='23514';
  end if;
  select item->>'name',coalesce(nullif(item->>'unit',''),'G') into v_missing_name,v_missing_unit
  from jsonb_array_elements(v_cali.items) item
  where public.cali29_product_id(item->>'name') is null limit 1;
  if found then
    raise exception 'cali29_product_mapping_required: % · %',v_missing_name,v_missing_unit using errcode='23514';
  end if;

  select * into v_tour from public.tours where id=p_tour_id for update;
  if not found or v_tour.status not in ('planned','in_progress','submitted') then
    raise exception 'tour_not_open' using errcode='23514';
  end if;
  if not exists(select 1 from public.profiles p where p.id=v_tour.driver_id and p.role='driver' and p.active) then
    raise exception 'active_driver_required' using errcode='23514';
  end if;
  if v_tour.status='submitted' then
    update public.tour_closures set status='rejected',reviewer_note='Tournée rouverte après ajout d’une commande.',
      reviewed_by=(select auth.uid()),reviewed_at=now() where tour_id=p_tour_id and status='submitted';
    update public.tours set status='in_progress',closed_at=null,updated_at=now() where id=p_tour_id;
    v_tour.status:='in_progress';
  end if;

  if v_cali.operational_order_id is not null then
    select * into v_existing from public.orders where id=v_cali.operational_order_id for update;
    if not found then raise exception 'linked_order_missing' using errcode='23503'; end if;
    v_order_id:=v_existing.id;
    if v_existing.source_system not in ('cali29','tourneo') or v_existing.status in ('in_delivery','delivered','cancelled') then
      raise exception 'order_not_reassignable' using errcode='23514';
    end if;
    v_same_assignment:=v_existing.status='assigned' and v_existing.tour_id=p_tour_id and v_existing.assigned_driver_id=v_tour.driver_id;
    v_cali_stock:=v_existing.source_system='cali29';
    if v_cali_stock then
      update public.order_items i set product_id=public.cali29_product_id(i.product_name),
        product_name=p.name,unit='G'
      from public.products p
      where i.order_id=v_order_id and i.product_id is null
        and p.id=public.cali29_product_id(i.product_name);
      if exists(select 1 from public.order_items where order_id=v_order_id and product_id is null) then
        raise exception 'cali29_product_mapping_required' using errcode='23514';
      end if;
      if v_existing.status='assigned' and not v_same_assignment then
        for v_item in select product_id,sum(quantity) quantity from public.order_items where order_id=v_order_id group by product_id order by product_id loop
          select coalesce(sum(sm.quantity),0) into v_open_reserved from public.stock_movements sm
          where sm.order_id=v_order_id and sm.product_id=v_item.product_id and sm.movement_type='reservation'
            and sm.created_at>coalesce((select max(done.created_at) from public.stock_movements done
              where done.order_id=v_order_id and done.product_id=v_item.product_id and done.movement_type in ('release','sale')),'-infinity'::timestamptz);
          if v_open_reserved>0 then
            select * into v_balance from public.stock_balances where location='driver' and driver_id=v_existing.assigned_driver_id and product_id=v_item.product_id for update;
            if not found or v_balance.quantity_reserved<v_open_reserved then raise exception 'reservation_state_invalid' using errcode='23514'; end if;
            update public.stock_balances set quantity_reserved=quantity_reserved-v_open_reserved,updated_at=now() where id=v_balance.id;
            insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
              values(v_item.product_id,v_existing.assigned_driver_id,v_order_id,'release',v_open_reserved,'Réaffectation CALI29', (select auth.uid()));
          end if;
        end loop;
      end if;
    end if;
  else
    v_address:=concat_ws(' ',nullif(btrim(v_cali.delivery->>'adresse'),''),nullif(btrim(v_cali.delivery->>'codePostal'),''),nullif(btrim(v_cali.delivery->>'ville'),''));
    insert into public.orders(customer_name,address,instructions,status,assigned_driver_id,tour_id,expected_total,source_system,external_reference,cali29_order_reference)
      values('Commande CALI29',v_address,concat_ws(E'\n',nullif(btrim(v_cali.delivery->>'heureSouhaitee'),''),nullif(btrim(v_cali.delivery->>'instructions'),'')),
        'assigned',v_tour.driver_id,p_tour_id,round(v_cali.total*100)::bigint,'cali29',v_cali.external_reference,v_cali.external_reference)
      returning id into v_order_id;
    insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
      select v_order_id,p.id,p.name,'G',public.cali29_stock_quantity(item),
        round(((item->>'unit_price')::numeric*(item->>'quantity')::numeric/public.cali29_stock_quantity(item))*100,2)
      from jsonb_array_elements(v_cali.items) item
      join public.products p on p.id=public.cali29_product_id(item->>'name');
    insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
      values(v_order_id,(select auth.uid()),'created_and_assigned','pending','assigned',
        jsonb_build_object('source','cali29','reference',v_cali.external_reference,'tour_id',p_tour_id));
  end if;

  if v_cali.operational_order_id is not null then
    if v_existing.source_system='tourneo' then
      perform public.assign_order(v_order_id,v_tour.driver_id,p_tour_id);
      v_cali_stock:=false;
    else
      update public.orders set assigned_driver_id=v_tour.driver_id,tour_id=p_tour_id,status='assigned',updated_at=now() where id=v_order_id;
    end if;
  end if;

  if v_cali_stock then
    for v_item in select product_id,sum(quantity) quantity from public.order_items where order_id=v_order_id group by product_id order by product_id loop
      select coalesce(sum(sm.quantity),0) into v_open_reserved from public.stock_movements sm
      where sm.order_id=v_order_id and sm.product_id=v_item.product_id and sm.movement_type='reservation'
        and sm.created_at>coalesce((select max(done.created_at) from public.stock_movements done
          where done.order_id=v_order_id and done.product_id=v_item.product_id and done.movement_type in ('release','sale')),'-infinity'::timestamptz);
      if v_open_reserved<v_item.quantity then
        select * into v_balance from public.stock_balances where location='driver' and driver_id=v_tour.driver_id and product_id=v_item.product_id for update;
        if not found then raise exception 'driver_stock_balance_missing' using errcode='23514'; end if;
        if v_balance.quantity_on_hand-v_balance.quantity_reserved<v_item.quantity-v_open_reserved then
          raise exception 'insufficient_driver_stock' using errcode='23514';
        end if;
        update public.stock_balances set quantity_reserved=quantity_reserved+(v_item.quantity-v_open_reserved),updated_at=now() where id=v_balance.id;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
          values(v_item.product_id,v_tour.driver_id,v_order_id,'reservation',v_item.quantity-v_open_reserved,'Réservation de commande CALI29', (select auth.uid()));
      end if;
    end loop;
  end if;

  if v_same_assignment then
    return jsonb_build_object('order_id',v_order_id,'tour_id',p_tour_id,'driver_id',v_tour.driver_id,
      'driver_name',(select full_name from public.profiles where id=v_tour.driver_id),'status','assigned','duplicate',true);
  end if;
  update public.cali29_confirmed_orders set workflow_status='assigned',operational_order_id=v_order_id,linked_tourneo_order_id=v_order_id where id=p_cali29_order_id;
  select full_name into v_driver_name from public.profiles where id=v_tour.driver_id;
  select count(*) into v_count from public.orders where tour_id=p_tour_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'cali29_order_assigned','order',v_order_id::text,
      jsonb_build_object('cali29_order_id',p_cali29_order_id,'tour_id',p_tour_id,'driver_id',v_tour.driver_id));
  insert into public.cali29_status_sync_outbox(external_reference,operational_order_id,status,event_key)
    values(v_cali.external_reference,v_order_id,'preparing',v_cali.external_reference||':assigned:'||gen_random_uuid()::text)
    on conflict(event_key) do nothing;
  return jsonb_build_object('order_id',v_order_id,'tour_id',p_tour_id,'driver_id',v_tour.driver_id,
    'driver_name',v_driver_name,'tour_status',v_tour.status,'tour_order_count',v_count,'status','assigned');
end $$;
revoke all on function public.assign_cali29_order_to_tour(uuid,uuid) from public,anon;
grant execute on function public.assign_cali29_order_to_tour(uuid,uuid) to authenticated;

-- Reconstituer les lignes CALI29 déjà importées depuis la charge d'origine.
-- Cela remplace les anciennes descriptions par les noms CALI29 et conserve les grammes.
delete from public.order_items i using public.orders o
where o.id=i.order_id and o.source_system='cali29'
  and exists(select 1 from public.cali29_confirmed_orders c where c.operational_order_id=o.id);
do $$
begin
  if exists(
    select 1 from public.orders o
    join public.cali29_confirmed_orders c on c.operational_order_id=o.id
    cross join lateral jsonb_array_elements(c.items) item
    where o.source_system='cali29' and public.cali29_product_id(item->>'name') is null
  ) then raise exception 'unmapped_historical_cali29_product'; end if;
end $$;
insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
select o.id,p.id,p.name,'G',public.cali29_stock_quantity(item),
  round(((item->>'unit_price')::numeric*(item->>'quantity')::numeric/public.cali29_stock_quantity(item))*100,2)
from public.orders o
join public.cali29_confirmed_orders c on c.operational_order_id=o.id
cross join lateral jsonb_array_elements(c.items) item
join public.products p on p.id=public.cali29_product_id(item->>'name')
where o.source_system='cali29';

-- Les procédures de livraison et de correction administra-tive avaient un garde-fou
-- qui excluait le stock CALI29. Les articles étant désormais mappés/réservés,
-- activer leur logique de stock pour toutes les sources.
do $$
declare
  v_definition text;
  v_updated text;
begin
  select pg_get_functiondef('public.record_order_outcome(uuid,text,numeric,text,uuid)'::regprocedure) into v_definition;
  v_updated:=regexp_replace(v_definition,'v_order\.source_system\s*<>\s*''cali29''','true','gi');
  if v_updated=v_definition then raise exception 'record_order_outcome stock guard was not found'; end if;
  execute v_updated;

  select pg_get_functiondef('public.admin_set_order_status(uuid,text,numeric,text,uuid)'::regprocedure) into v_definition;
  v_updated:=regexp_replace(v_definition,'v_order\.source_system\s*<>\s*''cali29''','true','gi');
  if v_updated=v_definition then raise exception 'admin_set_order_status stock guard was not found'; end if;
  execute v_updated;
end $$;

create or replace function public.admin_reconcile_cali29_delivered_stock()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order record;
  v_item record;
  v_balance public.stock_balances%rowtype;
  v_sold numeric;
  v_delta numeric;
  v_open_reserved numeric;
  v_processed integer:=0;
  v_pending integer:=0;
  v_details jsonb:='[]'::jsonb;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  update public.order_items i set product_id=p.id,product_name=p.name,unit='G'
  from public.orders o, public.products p
  where o.id=i.order_id and o.source_system='cali29' and i.product_id is null
    and p.id=public.cali29_product_id(i.product_name);

  -- Les anciennes affectations CALI29 n'avaient pas de réservation de stock.
  -- Réserver uniquement la différence manquante, sans jamais dépasser le disponible.
  for v_order in select id,order_number,assigned_driver_id from public.orders
    where source_system='cali29' and status in ('assigned','in_delivery') and assigned_driver_id is not null
    order by created_at loop
    for v_item in select product_id,sum(quantity) quantity,min(product_name) product_name
      from public.order_items where order_id=v_order.id and product_id is not null
      group by product_id order by product_id loop
      select coalesce(sum(sm.quantity),0) into v_open_reserved from public.stock_movements sm
      where sm.order_id=v_order.id and sm.product_id=v_item.product_id and sm.movement_type='reservation'
        and sm.created_at>coalesce((select max(done.created_at) from public.stock_movements done
          where done.order_id=v_order.id and done.product_id=v_item.product_id and done.movement_type in ('release','sale')),'-infinity'::timestamptz);
      v_delta:=v_item.quantity-v_open_reserved;
      if v_delta<=0 then continue; end if;
      select * into v_balance from public.stock_balances
        where location='driver' and driver_id=v_order.assigned_driver_id and product_id=v_item.product_id for update;
      if not found or v_balance.quantity_on_hand-v_balance.quantity_reserved<v_delta then
        v_pending:=v_pending+1;
        v_details:=v_details||jsonb_build_array(jsonb_build_object('order_number',v_order.order_number,'product',v_item.product_name,'reason','insufficient_driver_stock_to_reserve','quantity_to_reserve',v_delta));
        continue;
      end if;
      update public.stock_balances set quantity_reserved=quantity_reserved+v_delta,updated_at=now() where id=v_balance.id;
      insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,v_order.id,'reservation',v_delta,'Rattrapage idempotent d’une affectation CALI29 antérieure',(select auth.uid()));
      v_processed:=v_processed+1;
    end loop;
  end loop;

  for v_order in select id,order_number,assigned_driver_id from public.orders
    where source_system='cali29' and status='delivered' and assigned_driver_id is not null order by delivered_at nulls last loop
    for v_item in select product_id,sum(quantity) quantity,min(product_name) product_name,min(unit) unit
      from public.order_items where order_id=v_order.id group by product_id order by product_id loop
      if v_item.product_id is null then
        v_pending:=v_pending+1;
        v_details:=v_details||jsonb_build_array(jsonb_build_object('order_number',v_order.order_number,'product',v_item.product_name,'unit',v_item.unit,'reason','mapping_required'));
        continue;
      end if;
      select coalesce(sum(quantity),0) into v_sold from public.stock_movements
        where order_id=v_order.id and product_id=v_item.product_id and movement_type='sale';
      v_delta:=v_item.quantity-v_sold;
      if v_delta<=0 then continue; end if;
      select * into v_balance from public.stock_balances
        where location='driver' and driver_id=v_order.assigned_driver_id and product_id=v_item.product_id for update;
      if not found or v_balance.quantity_on_hand<v_delta then
        v_pending:=v_pending+1;
        v_details:=v_details||jsonb_build_array(jsonb_build_object('order_number',v_order.order_number,'product',v_item.product_name,'unit',v_item.unit,'reason','insufficient_driver_stock','quantity_to_remove',v_delta));
        continue;
      end if;
      update public.stock_balances set quantity_on_hand=quantity_on_hand-v_delta,updated_at=now() where id=v_balance.id;
      insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,v_order.id,'sale',v_delta,'Rattrapage idempotent d’une livraison CALI29 antérieure',(select auth.uid()));
      v_processed:=v_processed+1;
    end loop;
  end loop;
  return jsonb_build_object('processed',v_processed,'pending',v_pending,'details',v_details);
end;
$$;
revoke all on function public.admin_reconcile_cali29_delivered_stock() from public,anon;
grant execute on function public.admin_reconcile_cali29_delivered_stock() to authenticated;

notify pgrst,'reload schema';
commit;
