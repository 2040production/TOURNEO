begin;

alter table public.orders
  add column if not exists cancellation_reason text;

create table if not exists public.admin_notifications (
  id bigint generated always as identity primary key,
  event_type text not null check (event_type in ('order_cancelled','order_not_delivered','tour_ready')),
  order_id uuid references public.orders(id) on delete cascade,
  tour_id uuid references public.tours(id) on delete cascade,
  title text not null,
  body text not null default '',
  dedupe_key text not null unique,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
alter table public.admin_notifications enable row level security;
revoke all on public.admin_notifications from public,anon,authenticated;
grant select,update on public.admin_notifications to authenticated;
drop policy if exists admin_notifications_admin_read on public.admin_notifications;
create policy admin_notifications_admin_read on public.admin_notifications for select to authenticated
  using ((select public.is_admin()));
drop policy if exists admin_notifications_admin_update on public.admin_notifications;
create policy admin_notifications_admin_update on public.admin_notifications for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create index if not exists admin_notifications_unread_idx on public.admin_notifications(created_at desc) where read_at is null;

create or replace function public.notify_order_workflow()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_total integer; v_final integer;
begin
  if new.status is not distinct from old.status then return new; end if;
  if new.status='cancelled' then
    insert into public.admin_notifications(event_type,order_id,tour_id,title,body,dedupe_key)
      values('order_cancelled',new.id,new.tour_id,'Commande annulée · #'||new.order_number,
        coalesce(nullif(new.cancellation_reason,''),'Motif non renseigné'),'order-cancelled:'||new.id::text||':'||new.updated_at::text)
      on conflict(dedupe_key) do nothing;
  elsif new.status='not_delivered' then
    insert into public.admin_notifications(event_type,order_id,tour_id,title,body,dedupe_key)
      values('order_not_delivered',new.id,new.tour_id,'Commande non livrée · #'||new.order_number,
        coalesce(nullif(new.non_delivery_reason,''),'Motif non renseigné'),'order-not-delivered:'||new.id::text||':'||new.updated_at::text)
      on conflict(dedupe_key) do nothing;
  end if;
  if new.tour_id is not null then
    select count(*),count(*) filter(where status in ('delivered','not_delivered','cancelled'))
      into v_total,v_final from public.orders where tour_id=new.tour_id;
    if v_total>0 and v_total=v_final then
      insert into public.admin_notifications(event_type,tour_id,title,body,dedupe_key)
        values('tour_ready',new.tour_id,'Tournée terminée · en attente de clôture administrative',
          'Toutes les commandes ont atteint un état final. Vérifie les montants et la situation de caisse.',
          'tour-ready:'||new.tour_id::text||':'||new.updated_at::text)
        on conflict(dedupe_key) do nothing;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists orders_workflow_admin_notifications on public.orders;
create trigger orders_workflow_admin_notifications after update of status on public.orders
  for each row execute function public.notify_order_workflow();
do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') and not exists(
    select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='admin_notifications') then
    alter publication supabase_realtime add table public.admin_notifications;
  end if;
end $$;

-- Preserve an administrator's cancellation reason in the order itself so the
-- notification, history and driver view all show the same explanation.
create or replace function public.cancel_order(p_order_id uuid,p_note text default '')
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_order public.orders%rowtype; v_item record; v_reason text := nullif(btrim(coalesce(p_note,'')), '');
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found or v_order.status not in ('pending','assigned','in_delivery') then
    raise exception 'order_not_cancellable' using errcode='22023';
  end if;
  if v_order.status in ('assigned','in_delivery') and v_order.source_system<>'cali29' then
    perform b.id from public.stock_balances b join public.order_items i on i.product_id=b.product_id
      where i.order_id=p_order_id and b.location='driver' and b.driver_id=v_order.assigned_driver_id
      order by b.driver_id,b.product_id for update of b;
    for v_item in select product_id,sum(quantity) quantity from public.order_items
      where order_id=p_order_id and product_id is not null group by product_id order by product_id loop
      update public.stock_balances set quantity_reserved=quantity_reserved-v_item.quantity,updated_at=now()
        where location='driver' and driver_id=v_order.assigned_driver_id and product_id=v_item.product_id
          and quantity_reserved>=v_item.quantity;
      if not found then raise exception 'reservation_state_invalid' using errcode='23514'; end if;
      insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'release',v_item.quantity,
          coalesce(v_reason,'Commande annulée'),(select auth.uid()));
    end loop;
  end if;
  update public.orders set status='cancelled',cancellation_reason=v_reason,cancelled_at=now(),updated_at=now()
    where id=p_order_id;
  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
    values(p_order_id,(select auth.uid()),'cancelled',v_order.status,'cancelled',jsonb_build_object('note',v_reason));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'order_cancelled','order',p_order_id::text,to_jsonb(v_order),
      jsonb_build_object('note',v_reason));
end;
$$;
revoke all on function public.cancel_order(uuid,text) from public,anon;
grant execute on function public.cancel_order(uuid,text) to authenticated;

create or replace function public.record_order_outcome(
  p_order_id uuid,
  p_status text,
  p_collected_amount numeric,
  p_reason text,
  p_action_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.orders%rowtype;
  v_tour public.tours%rowtype;
  v_item record;
  v_balance public.stock_balances%rowtype;
  v_existing jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason,'')), '');
begin
  if not (select public.is_active_user()) or (select auth.uid()) is null then
    raise exception 'active_user_required' using errcode='42501';
  end if;
  if p_action_id is null then raise exception 'action_id_required' using errcode='22023'; end if;
  if p_status not in ('in_delivery','delivered','not_delivered','cancelled') then
    raise exception 'invalid_driver_status' using errcode='22023';
  end if;
  select result into v_existing from public.sync_actions
    where actor_id=(select auth.uid()) and action_id=p_action_id;
  if found then return v_existing; end if;

  select * into v_order from public.orders where id=p_order_id for update;
  if not found or v_order.tour_id is null or v_order.assigned_driver_id is distinct from (select auth.uid()) then
    raise exception 'order_not_assigned_to_user' using errcode='42501';
  end if;
  select * into v_tour from public.tours where id=v_order.tour_id for update;
  if not found or v_tour.driver_id is distinct from (select auth.uid()) then
    raise exception 'tour_not_owned' using errcode='42501';
  end if;
  select result into v_existing from public.sync_actions
    where actor_id=(select auth.uid()) and action_id=p_action_id;
  if found then return v_existing; end if;

  if p_status='in_delivery' then
    if v_order.status<>'assigned' or v_tour.status<>'in_progress' then
      raise exception 'invalid_status_transition' using errcode='22023';
    end if;
    update public.orders set status='in_delivery',started_at=coalesce(started_at,now()),updated_at=now()
      where id=p_order_id;
  elsif p_status='delivered' then
    if v_order.status<>'in_delivery' or p_collected_amount is null or p_collected_amount<0 then
      raise exception 'invalid_delivery' using errcode='22023';
    end if;
    if v_order.source_system<>'cali29' then
      for v_item in select product_id,sum(quantity) quantity from public.order_items
        where order_id=p_order_id group by product_id order by product_id loop
        if v_item.product_id is null then raise exception 'order_item_product_required' using errcode='22023'; end if;
        select * into v_balance from public.stock_balances
          where location='driver' and driver_id=v_order.assigned_driver_id and product_id=v_item.product_id for update;
        if not found or v_balance.quantity_reserved<v_item.quantity or v_balance.quantity_on_hand<v_item.quantity then
          raise exception 'stock_reservation_invalid' using errcode='23514';
        end if;
        update public.stock_balances set quantity_on_hand=quantity_on_hand-v_item.quantity,
          quantity_reserved=quantity_reserved-v_item.quantity,updated_at=now() where id=v_balance.id;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
          values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'sale',v_item.quantity,
            'Vente lors de la livraison',(select auth.uid()));
      end loop;
    end if;
    update public.orders set status='delivered',collected_amount=round(p_collected_amount*100)::bigint,
      delivered_at=now(),updated_at=now() where id=p_order_id;
    insert into public.cash_entries(tour_id,order_id,entry_type,amount,note,created_by,idempotency_key)
      values(v_order.tour_id,p_order_id,'collection',round(p_collected_amount*100)::bigint,
        'Encaissement déclaré par le livreur',(select auth.uid()),'delivery:'||p_order_id::text)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
  else
    if v_order.status not in ('assigned','in_delivery') or v_reason is null then
      raise exception 'delivery_reason_required' using errcode='22023';
    end if;
    if v_order.source_system<>'cali29' then
      for v_item in select product_id,sum(quantity) quantity from public.order_items
        where order_id=p_order_id and product_id is not null group by product_id order by product_id loop
        update public.stock_balances set quantity_reserved=quantity_reserved-v_item.quantity,updated_at=now()
          where location='driver' and driver_id=v_order.assigned_driver_id and product_id=v_item.product_id
            and quantity_reserved>=v_item.quantity;
        if not found then raise exception 'reservation_state_invalid' using errcode='23514'; end if;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
          values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'release',v_item.quantity,v_reason,(select auth.uid()));
      end loop;
    end if;
    if p_status='cancelled' then
      update public.orders set status='cancelled',cancellation_reason=v_reason,cancelled_at=now(),updated_at=now()
        where id=p_order_id;
    else
      update public.orders set status='not_delivered',non_delivery_reason=v_reason,updated_at=now()
        where id=p_order_id;
    end if;
  end if;

  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
    values(p_order_id,(select auth.uid()),p_status,v_order.status,p_status,
      jsonb_build_object('collected_amount_cents',case when p_collected_amount is null then null else round(p_collected_amount*100)::bigint end,'reason',v_reason));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'order_status_changed','order',p_order_id::text,to_jsonb(v_order),
      jsonb_build_object('status',p_status,'reason',v_reason,'collected_amount_cents',case when p_collected_amount is null then null else round(p_collected_amount*100)::bigint end));
  insert into public.sync_actions(actor_id,action_id,entity_id,action,result)
    values((select auth.uid()),p_action_id,p_order_id,p_status,jsonb_build_object('order_id',p_order_id,'status',p_status));
  return jsonb_build_object('order_id',p_order_id,'status',p_status);
end;
$$;
revoke all on function public.record_order_outcome(uuid,text,numeric,text,uuid) from public,anon;
grant execute on function public.record_order_outcome(uuid,text,numeric,text,uuid) to authenticated;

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
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into v_cali from public.cali29_confirmed_orders where id=p_cali29_order_id for update;
  if not found or v_cali.workflow_status not in ('validated','assigned','not_delivered') then
    raise exception 'cali29_order_not_assignable' using errcode='23514';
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
    if v_existing.status='assigned' and v_existing.tour_id=p_tour_id and v_existing.assigned_driver_id=v_tour.driver_id then
      return jsonb_build_object('order_id',v_order_id,'tour_id',p_tour_id,'driver_id',v_tour.driver_id,
        'driver_name',(select full_name from public.profiles where id=v_tour.driver_id),'status','assigned','duplicate',true);
    end if;
  else
    v_address:=concat_ws(' ',nullif(btrim(v_cali.delivery->>'adresse'),''),nullif(btrim(v_cali.delivery->>'codePostal'),''),nullif(btrim(v_cali.delivery->>'ville'),''));
    insert into public.orders(customer_name,address,instructions,status,assigned_driver_id,tour_id,expected_total,source_system,external_reference,cali29_order_reference)
      values('Commande CALI29',v_address,concat_ws(E'\n',nullif(btrim(v_cali.delivery->>'heureSouhaitee'),''),nullif(btrim(v_cali.delivery->>'instructions'),'')),
        'assigned',v_tour.driver_id,p_tour_id,round(v_cali.total*100)::bigint,'cali29',v_cali.external_reference,v_cali.external_reference)
      returning id into v_order_id;
    insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
      select v_order_id,null,item->>'name',coalesce(nullif(item->>'unit',''),'unité'),(item->>'quantity')::numeric,
        round((item->>'unit_price')::numeric*100)::bigint from jsonb_array_elements(v_cali.items) item;
    insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
      values(v_order_id,(select auth.uid()),'created_and_assigned','pending','assigned',
        jsonb_build_object('source','cali29','reference',v_cali.external_reference,'tour_id',p_tour_id));
  end if;
  if v_cali.operational_order_id is not null then
    if v_existing.source_system not in ('cali29','tourneo') or v_existing.status in ('in_delivery','delivered','cancelled') then
      raise exception 'order_not_reassignable' using errcode='23514';
    end if;
    insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
      values(v_order_id,(select auth.uid()),'reassigned',v_existing.status,'assigned',
        jsonb_build_object('old_tour_id',v_existing.tour_id,'new_tour_id',p_tour_id,'old_driver_id',v_existing.assigned_driver_id,'new_driver_id',v_tour.driver_id));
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

-- A courier can never submit or approve a final tour closure.
revoke all on function public.submit_tour_closure(uuid,numeric,text) from public,anon,authenticated;

create or replace function public.admin_close_tour(
  p_tour_id uuid,p_received_amount numeric,p_note text default '',p_action_id uuid default gen_random_uuid()
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tour public.tours%rowtype;
  v_closure public.tour_closures%rowtype;
  v_expected bigint;
  v_received bigint;
  v_result jsonb;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_action_id is null or p_received_amount is null or p_received_amount<0 then
    raise exception 'valid_received_amount_required' using errcode='22023';
  end if;
  select result into v_result from public.sync_actions
    where actor_id=(select auth.uid()) and action_id=p_action_id;
  if found then return v_result; end if;

  select * into v_tour from public.tours where id=p_tour_id for update;
  if not found or v_tour.status not in ('planned','in_progress','submitted') then
    raise exception 'tour_not_closable' using errcode='23514';
  end if;
  perform 1 from public.profiles where id=v_tour.driver_id and role='driver' for update;
  if not found then raise exception 'driver_not_found' using errcode='23514'; end if;
  if exists(select 1 from public.orders where tour_id=p_tour_id and status in ('assigned','in_delivery')) then
    raise exception 'unfinished_tour_orders' using errcode='23514';
  end if;
  v_received:=round(p_received_amount*100)::bigint;
  select coalesce(sum(case when entry_type in ('collection','adjustment','opening_balance') then amount else -abs(amount) end),0)::bigint
    into v_expected from public.cash_entries where tour_id=p_tour_id;
  select * into v_closure from public.tour_closures where tour_id=p_tour_id for update;

  if found and v_closure.status='submitted' then
    perform public.review_tour_closure(v_closure.id,true,coalesce(p_note,''),p_received_amount);
  else
    if found and v_closure.status='approved' then raise exception 'tour_already_closed' using errcode='23505'; end if;
    if found then
      update public.tour_closures set expected_cash=v_expected,actual_cash=v_received,received_cash=v_received,
        status='submitted',driver_note='',reviewer_note='',submitted_at=now(),reviewed_by=null,reviewed_at=null
        where id=v_closure.id;
    else
      insert into public.tour_closures(tour_id,driver_id,expected_cash,actual_cash,received_cash,status,driver_note,reviewer_note,reviewed_by,reviewed_at)
        values(p_tour_id,v_tour.driver_id,v_expected,v_received,v_received,'submitted','',coalesce(p_note,''),(select auth.uid()),now())
        returning * into v_closure;
    end if;
    perform public.review_tour_closure(v_closure.id,true,coalesce(p_note,''),p_received_amount);
  end if;
  v_result:=jsonb_build_object('tour_id',p_tour_id,'closed',true,'received_cash_cents',v_received);
  insert into public.sync_actions(actor_id,action_id,entity_id,action,result)
    values((select auth.uid()),p_action_id,p_tour_id,'admin_close_tour',v_result);
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'tour_closed_by_admin','tour',p_tour_id::text,
      jsonb_build_object('expected_cash_cents',v_expected,'received_cash_cents',v_received,'note',coalesce(p_note,'')));
  return v_result;
end;
$$;
revoke all on function public.admin_close_tour(uuid,numeric,text,uuid) from public,anon;
grant execute on function public.admin_close_tour(uuid,numeric,text,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
