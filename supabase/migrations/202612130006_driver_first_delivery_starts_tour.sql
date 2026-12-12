begin;

-- Store the start time on the order as well as on its tour. Earlier functions
-- wrote this value before the orders column had been added.
alter table public.orders
  add column if not exists started_at timestamptz;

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
    if v_order.status<>'assigned' or v_tour.status not in ('planned','in_progress') then
      raise exception 'invalid_status_transition' using errcode='22023';
    end if;
    -- Starting the first delivery starts its tour in the same transaction.
    if v_tour.status='planned' then
      update public.tours set status='in_progress',started_at=coalesce(started_at,now()),updated_at=now()
      where id=v_tour.id;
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
notify pgrst,'reload schema';
commit;
