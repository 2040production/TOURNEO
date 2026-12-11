begin;

alter table public.cali29_confirmed_orders
  add column if not exists cali29_order_id uuid,
  add column if not exists customer_id uuid,
  add column if not exists workflow_status text not null default 'pending',
  add column if not exists refusal_reason text,
  add column if not exists operational_order_id uuid;
do $$ begin
  alter table public.cali29_confirmed_orders add constraint cali29_confirmed_orders_workflow_status_check
    check (workflow_status in ('pending','validated','refused','assigned','in_delivery','delivered','not_delivered','cancelled'));
exception when duplicate_object then null; end $$;
update public.cali29_confirmed_orders set
  cali29_order_id=case when original_payload->>'cali29_order_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then (original_payload->>'cali29_order_id')::uuid else null end,
  customer_id=case when original_payload->>'customer_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then (original_payload->>'customer_id')::uuid else null end
where cali29_order_id is null or customer_id is null;
do $$ begin
  alter table public.cali29_confirmed_orders add constraint cali29_confirmed_orders_operational_order_fk
    foreign key (operational_order_id) references public.orders(id) on delete restrict;
exception when duplicate_object then null; end $$;
create unique index if not exists cali29_confirmed_orders_order_id_uidx
  on public.cali29_confirmed_orders(cali29_order_id) where cali29_order_id is not null;
create unique index if not exists cali29_confirmed_orders_operational_order_uidx
  on public.cali29_confirmed_orders(operational_order_id) where operational_order_id is not null;
update public.cali29_confirmed_orders c set operational_order_id=c.linked_tourneo_order_id
  where c.operational_order_id is null and c.linked_tourneo_order_id is not null;

create table if not exists public.cali29_status_sync_outbox (
  id bigint generated always as identity primary key,
  external_reference text not null,
  operational_order_id uuid,
  status text not null,
  event_key text not null unique,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  attempts integer not null default 0,
  last_error text
);
alter table public.cali29_status_sync_outbox enable row level security;
revoke all on public.cali29_status_sync_outbox from public, anon, authenticated;
grant select, update on public.cali29_status_sync_outbox to service_role;

create or replace function public.receive_cali29_order(p_order jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_inserted boolean := false; v_reference text; v_total numeric(12,2);
begin
  if jsonb_typeof(p_order) is distinct from 'object'
    or nullif(btrim(p_order->>'reference'),'') is null
    or jsonb_typeof(p_order->'items') is distinct from 'array'
    or jsonb_array_length(p_order->'items') = 0
    or jsonb_typeof(p_order->'delivery') is distinct from 'object' then
    raise exception 'invalid_cali29_order' using errcode='22023';
  end if;
  v_reference := btrim(p_order->>'reference');
  v_total := nullif(p_order->>'total','')::numeric;
  if v_total is null or v_total < 0 then raise exception 'invalid_cali29_total' using errcode='22023'; end if;
  if nullif(p_order->>'cali29_order_id','') is not null then
    perform pg_advisory_xact_lock(hashtext('cali29-order:'||(p_order->>'cali29_order_id')));
    select id into v_id from public.cali29_confirmed_orders where cali29_order_id=(p_order->>'cali29_order_id')::uuid for update;
    if found then
      update public.cali29_confirmed_orders set customer_id=coalesce(customer_id,nullif(p_order->>'customer_id','')::uuid) where id=v_id;
      return jsonb_build_object('id',v_id,'duplicate',true,'status',(select workflow_status from public.cali29_confirmed_orders where id=v_id));
    end if;
  end if;
  if exists (select 1 from jsonb_array_elements(p_order->'items') x(item)
    where nullif(btrim(item->>'name'),'') is null
      or coalesce(nullif(item->>'quantity','')::numeric,0)<=0
      or coalesce(nullif(item->>'unit_price','')::numeric,-1)<0) then
    raise exception 'invalid_cali29_item' using errcode='22023';
  end if;
  insert into public.cali29_confirmed_orders(external_reference,cali29_order_id,customer_id,customer_name,customer_phone,delivery,items,totals,total,original_payload)
  values(v_reference,nullif(p_order->>'cali29_order_id','')::uuid,nullif(p_order->>'customer_id','')::uuid,
    coalesce(nullif(btrim(p_order->>'customer_name'),''),'Client'),coalesce(p_order->>'customer_phone',''),
    p_order->'delivery',p_order->'items',coalesce(p_order->'totals','{}'::jsonb),v_total,p_order)
  on conflict (external_reference) do nothing returning id into v_id;
  v_inserted := found;
  if not v_inserted then
    select id into v_id from public.cali29_confirmed_orders where external_reference=v_reference for update;
    update public.cali29_confirmed_orders set cali29_order_id=coalesce(cali29_order_id,nullif(p_order->>'cali29_order_id','')::uuid),
      customer_id=coalesce(customer_id,nullif(p_order->>'customer_id','')::uuid) where id=v_id;
  end if;
  return jsonb_build_object('id',v_id,'duplicate',not v_inserted,'status',
    (select workflow_status from public.cali29_confirmed_orders where id=v_id));
end $$;
revoke all on function public.receive_cali29_order(jsonb) from public, anon, authenticated;
grant execute on function public.receive_cali29_order(jsonb) to service_role;

create or replace function public.admin_set_cali29_order_decision(p_order_id uuid,p_decision text,p_reason text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.cali29_confirmed_orders%rowtype; v_next text;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_decision not in ('validated','refused') then raise exception 'invalid_decision' using errcode='22023'; end if;
  select * into v_order from public.cali29_confirmed_orders where id=p_order_id for update;
  if not found then raise exception 'cali29_order_not_found' using errcode='P0002'; end if;
  if v_order.workflow_status <> 'pending' then
    if v_order.workflow_status=p_decision then return jsonb_build_object('id',v_order.id,'status',v_order.workflow_status,'duplicate',true); end if;
    raise exception 'cali29_order_already_decided' using errcode='23514';
  end if;
  if p_decision='refused' and nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'refusal_reason_required' using errcode='22023'; end if;
  v_next:=p_decision;
  update public.cali29_confirmed_orders set workflow_status=v_next,refusal_reason=case when v_next='refused' then btrim(p_reason) else null end where id=p_order_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'cali29_order_'||v_next,'cali29_confirmed_order',p_order_id::text,
      jsonb_build_object('status',v_order.workflow_status),jsonb_build_object('status',v_next,'reason',nullif(btrim(p_reason),'')));
  insert into public.cali29_status_sync_outbox(external_reference,operational_order_id,status,event_key)
    values(v_order.external_reference,null,case when v_next='validated' then 'confirmed' else 'rejected' end,
      v_order.external_reference||':'||v_next) on conflict(event_key) do nothing;
  return jsonb_build_object('id',p_order_id,'status',v_next,'duplicate',false);
end $$;
revoke all on function public.admin_set_cali29_order_decision(uuid,text,text) from public,anon;
grant execute on function public.admin_set_cali29_order_decision(uuid,text,text) to authenticated;

create or replace function public.assign_cali29_order_to_tour(p_cali29_order_id uuid,p_tour_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_cali public.cali29_confirmed_orders%rowtype; v_tour public.tours%rowtype; v_existing public.orders%rowtype; v_order_id uuid; v_driver_name text; v_count integer; v_address text;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into v_cali from public.cali29_confirmed_orders where id=p_cali29_order_id for update;
  if not found then raise exception 'cali29_order_not_found' using errcode='P0002'; end if;
  if v_cali.workflow_status not in ('validated','assigned','not_delivered') then raise exception 'cali29_order_not_assignable' using errcode='23514'; end if;
  select * into v_tour from public.tours where id=p_tour_id for update;
  if not found or v_tour.status not in ('planned','in_progress') then raise exception 'tour_not_open' using errcode='23514'; end if;
  if not exists(select 1 from public.profiles p where p.id=v_tour.driver_id and p.role='driver' and p.active) then raise exception 'active_driver_required' using errcode='23514'; end if;
  if v_cali.operational_order_id is not null then
    select * into v_existing from public.orders where id=v_cali.operational_order_id for update;
    if not found then raise exception 'linked_order_missing' using errcode='23503'; end if;
    v_order_id:=v_existing.id;
    if v_existing.status='assigned' and v_existing.tour_id=p_tour_id and v_existing.assigned_driver_id=v_tour.driver_id then
      return jsonb_build_object('order_id',v_order_id,'tour_id',p_tour_id,'driver_id',v_tour.driver_id,'driver_name',(select full_name from public.profiles where id=v_tour.driver_id),'status','assigned','duplicate',true);
    end if;
  else
    v_address:=concat_ws(' ',nullif(btrim(v_cali.delivery->>'adresse'),''),nullif(btrim(v_cali.delivery->>'codePostal'),''),nullif(btrim(v_cali.delivery->>'ville'),''));
    insert into public.orders(customer_name,address,instructions,status,assigned_driver_id,tour_id,expected_total,source_system,external_reference,cali29_order_reference)
      values('Commande CALI29',v_address,concat_ws(E'\n',nullif(btrim(v_cali.delivery->>'heureSouhaitee'),''),nullif(btrim(v_cali.delivery->>'instructions'),'')),
        'assigned',v_tour.driver_id,p_tour_id,round(v_cali.total*100)::bigint,'cali29',v_cali.external_reference,v_cali.external_reference) returning id into v_order_id;
    insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
      select v_order_id,null,item->>'name',coalesce(nullif(item->>'unit',''),'unité'),(item->>'quantity')::numeric,round((item->>'unit_price')::numeric*100)::bigint
      from jsonb_array_elements(v_cali.items) item;
    insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
      values(v_order_id,(select auth.uid()),'created_and_assigned','pending','assigned',jsonb_build_object('source','cali29','reference',v_cali.external_reference,'tour_id',p_tour_id));
  end if;
  if v_cali.operational_order_id is not null then
    if v_existing.source_system not in ('cali29','tourneo') then raise exception 'not_cali29_order' using errcode='23514'; end if;
    if exists(select 1 from public.orders where id=v_order_id and status in ('in_delivery','delivered','cancelled')) then raise exception 'order_not_reassignable' using errcode='23514'; end if;
    insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
      select id,(select auth.uid()),'reassigned',status,'assigned',jsonb_build_object('old_tour_id',tour_id,'new_tour_id',p_tour_id,'old_driver_id',assigned_driver_id,'new_driver_id',v_tour.driver_id)
      from public.orders where id=v_order_id;
    if v_existing.source_system='tourneo' then
      perform public.assign_order(v_order_id,v_tour.driver_id,p_tour_id);
    else
      update public.orders set assigned_driver_id=v_tour.driver_id,tour_id=p_tour_id,status='assigned',updated_at=now() where id=v_order_id;
    end if;
  end if;
  update public.cali29_confirmed_orders set workflow_status='assigned',operational_order_id=v_order_id,linked_tourneo_order_id=v_order_id where id=p_cali29_order_id;
  select full_name into v_driver_name from public.profiles where id=v_tour.driver_id;
  select count(*) into v_count from public.orders where tour_id=p_tour_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'cali29_order_assigned','order',v_order_id::text,jsonb_build_object('cali29_order_id',p_cali29_order_id,'tour_id',p_tour_id,'driver_id',v_tour.driver_id));
  insert into public.cali29_status_sync_outbox(external_reference,operational_order_id,status,event_key)
    values(v_cali.external_reference,v_order_id,'preparing',v_cali.external_reference||':assigned:'||gen_random_uuid()::text) on conflict(event_key) do nothing;
  return jsonb_build_object('order_id',v_order_id,'tour_id',p_tour_id,'driver_id',v_tour.driver_id,'driver_name',v_driver_name,'tour_status',v_tour.status,'tour_order_count',v_count,'status','assigned');
end $$;

create or replace function public.record_order_outcome(
  p_order_id uuid,p_status text,p_collected_amount numeric,p_reason text,p_action_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.orders%rowtype; v_tour public.tours%rowtype; v_item record; v_balance public.stock_balances%rowtype; v_existing jsonb;
begin
  if not (select public.is_active_user()) or (select auth.uid()) is null then raise exception 'active_user_required' using errcode='42501'; end if;
  if p_action_id is null then raise exception 'action_id_required' using errcode='22023'; end if;
  if p_status not in ('in_delivery','delivered','not_delivered') then raise exception 'invalid_driver_status' using errcode='22023'; end if;
  select result into v_existing from public.sync_actions where actor_id=(select auth.uid()) and action_id=p_action_id;
  if found then return v_existing; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found or v_order.tour_id is null or v_order.assigned_driver_id is distinct from (select auth.uid()) then raise exception 'order_not_assigned_to_user' using errcode='42501'; end if;
  select * into v_tour from public.tours where id=v_order.tour_id for update;
  if not found or v_tour.driver_id is distinct from (select auth.uid()) then raise exception 'tour_not_owned' using errcode='42501'; end if;
  if p_status='in_delivery' then
    if v_order.status<>'assigned' or v_tour.status<>'in_progress' then raise exception 'invalid_status_transition' using errcode='22023'; end if;
    update public.orders set status='in_delivery',started_at=coalesce(started_at,now()),updated_at=now() where id=p_order_id;
  elsif p_status='delivered' then
    if v_order.status<>'in_delivery' or p_collected_amount is null or p_collected_amount<0 then raise exception 'invalid_delivery' using errcode='22023'; end if;
    if v_order.source_system<>'cali29' then
      for v_item in select product_id,sum(quantity) quantity from public.order_items where order_id=p_order_id group by product_id order by product_id loop
        if v_item.product_id is null then raise exception 'order_item_product_required' using errcode='22023'; end if;
        select * into v_balance from public.stock_balances where location='driver' and driver_id=v_order.assigned_driver_id and product_id=v_item.product_id for update;
        if not found or v_balance.quantity_reserved<v_item.quantity or v_balance.quantity_on_hand<v_item.quantity then raise exception 'stock_reservation_invalid' using errcode='23514'; end if;
        update public.stock_balances set quantity_on_hand=quantity_on_hand-v_item.quantity,quantity_reserved=quantity_reserved-v_item.quantity,updated_at=now() where id=v_balance.id;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by) values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'sale',v_item.quantity,'Vente lors de la livraison',(select auth.uid()));
      end loop;
    end if;
    update public.orders set status='delivered',collected_amount=round(p_collected_amount*100)::bigint,delivered_at=now(),updated_at=now() where id=p_order_id;
    insert into public.cash_entries(tour_id,order_id,entry_type,amount,note,created_by) values(v_order.tour_id,p_order_id,'collection',round(p_collected_amount*100)::bigint,'Encaissement déclaré par le livreur',(select auth.uid()));
  else
    if v_order.status not in ('assigned','in_delivery') or nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'delivery_reason_required' using errcode='22023'; end if;
    if v_order.source_system<>'cali29' then
      for v_item in select product_id,sum(quantity) quantity from public.order_items where order_id=p_order_id and product_id is not null group by product_id order by product_id loop
        update public.stock_balances set quantity_reserved=quantity_reserved-v_item.quantity,updated_at=now() where location='driver' and driver_id=v_order.assigned_driver_id and product_id=v_item.product_id and quantity_reserved>=v_item.quantity;
        if not found then raise exception 'reservation_state_invalid' using errcode='23514'; end if;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by) values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'release',v_item.quantity,btrim(p_reason),(select auth.uid()));
      end loop;
    end if;
    update public.orders set status='not_delivered',non_delivery_reason=btrim(p_reason),updated_at=now() where id=p_order_id;
  end if;
  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
    values(p_order_id,(select auth.uid()),p_status,v_order.status,p_status,jsonb_build_object('collected_amount_cents',case when p_collected_amount is null then null else round(p_collected_amount*100)::bigint end,'reason',p_reason));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'order_status_changed','order',p_order_id::text,to_jsonb(v_order),jsonb_build_object('status',p_status,'collected_amount_cents',case when p_collected_amount is null then null else round(p_collected_amount*100)::bigint end,'reason',p_reason));
  insert into public.sync_actions(actor_id,action_id,entity_id,action,result) values((select auth.uid()),p_action_id,p_order_id,p_status,jsonb_build_object('order_id',p_order_id,'status',p_status));
  return jsonb_build_object('order_id',p_order_id,'status',p_status);
end $$;
revoke all on function public.record_order_outcome(uuid,text,numeric,text,uuid) from public,anon;
grant execute on function public.record_order_outcome(uuid,text,numeric,text,uuid) to authenticated;
revoke all on function public.assign_cali29_order_to_tour(uuid,uuid) from public,anon;
grant execute on function public.assign_cali29_order_to_tour(uuid,uuid) to authenticated;
revoke all on function public.mark_cali29_order_manually_entered(uuid) from public,anon,authenticated;
revoke all on function public.link_cali29_order_to_tourneo(uuid,uuid) from public,anon,authenticated;

create or replace function public.enqueue_cali29_order_status()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_status text; v_reference text;
begin
  if (new.source_system<>'cali29' and new.cali29_order_reference is null) or new.status is not distinct from old.status then return new; end if;
  v_reference:=coalesce(new.cali29_order_reference,new.external_reference);
  v_status:=case new.status when 'in_delivery' then 'shipped' when 'delivered' then 'completed' when 'not_delivered' then 'not_delivered' when 'cancelled' then 'cancelled' else null end;
  if v_status is not null then
    insert into public.cali29_status_sync_outbox(external_reference,operational_order_id,status,event_key)
      values(v_reference,new.id,v_status,v_reference||':'||new.status||':'||new.updated_at::text) on conflict(event_key) do nothing;
  end if;
  return new;
end $$;
drop trigger if exists cali29_order_status_outbox on public.orders;
create trigger cali29_order_status_outbox after update of status on public.orders for each row execute function public.enqueue_cali29_order_status();

create or replace function public.sync_cali29_inbox_status()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_status text; v_reference text;
begin
  v_reference:=coalesce(new.cali29_order_reference,case when new.source_system='cali29' then new.external_reference else null end);
  if v_reference is null or new.status is not distinct from old.status then return new; end if;
  v_status:=case new.status when 'assigned' then 'assigned' when 'in_delivery' then 'in_delivery' when 'delivered' then 'delivered' when 'not_delivered' then 'not_delivered' when 'cancelled' then 'cancelled' else null end;
  if v_status is not null then update public.cali29_confirmed_orders set workflow_status=v_status,operational_order_id=new.id,linked_tourneo_order_id=new.id where external_reference=v_reference; end if;
  return new;
end $$;
drop trigger if exists cali29_order_inbox_status on public.orders;
create trigger cali29_order_inbox_status after update of status on public.orders for each row execute function public.sync_cali29_inbox_status();

do $$ begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime') and not exists (
    select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='cali29_confirmed_orders') then
    alter publication supabase_realtime add table public.cali29_confirmed_orders;
  end if;
end $$;
notify pgrst,'reload schema';
commit;
