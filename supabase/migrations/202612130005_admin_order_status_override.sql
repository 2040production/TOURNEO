begin;

create or replace function public.admin_set_order_status(
  p_order_id uuid,
  p_status text,
  p_collected_amount numeric default null,
  p_note text default '',
  p_action_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_tour public.tours%rowtype;
  v_item record;
  v_balance public.stock_balances%rowtype;
  v_existing jsonb;
  v_note text := nullif(btrim(coalesce(p_note,'')), '');
  v_old_cents bigint := 0;
  v_new_cents bigint := 0;
  v_cash_delta bigint := 0;
  v_current_active boolean;
  v_target_active boolean;
  v_current_delivered boolean;
  v_target_delivered boolean;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if p_action_id is null then raise exception 'action_id_required' using errcode='22023'; end if;
  if p_status is null or p_status not in ('assigned','in_delivery','delivered','not_delivered','cancelled') then
    raise exception 'invalid_order_status' using errcode='22023';
  end if;
  if v_note is null then raise exception 'admin_note_required' using errcode='22023'; end if;
  if p_status='delivered' and (p_collected_amount is null or p_collected_amount<0) then
    raise exception 'valid_collected_amount_required' using errcode='22023';
  end if;

  select result into v_existing from public.sync_actions
  where actor_id=(select auth.uid()) and action_id=p_action_id;
  if found then return v_existing; end if;

  select * into v_order from public.orders where id=p_order_id for update;
  if not found or v_order.tour_id is null or v_order.assigned_driver_id is null then
    raise exception 'order_not_assigned' using errcode='22023';
  end if;
  select * into v_tour from public.tours where id=v_order.tour_id for update;
  if not found or v_tour.driver_id is distinct from v_order.assigned_driver_id
     or v_tour.status not in ('planned','in_progress') then
    raise exception 'tour_not_editable' using errcode='22023';
  end if;
  select result into v_existing from public.sync_actions
  where actor_id=(select auth.uid()) and action_id=p_action_id;
  if found then return v_existing; end if;

  if v_order.status not in ('assigned','in_delivery','delivered','not_delivered','cancelled') then
    raise exception 'order_status_not_correctable' using errcode='22023';
  end if;
  if p_status in ('in_delivery','delivered') and v_tour.status='planned' then
    update public.tours set status='in_progress',started_at=coalesce(started_at,now()),updated_at=now()
    where id=v_tour.id;
    v_tour.status:='in_progress';
  end if;

  v_current_active := v_order.status in ('assigned','in_delivery');
  v_target_active := p_status in ('assigned','in_delivery');
  v_current_delivered := v_order.status='delivered';
  v_target_delivered := p_status='delivered';
  v_old_cents := case when v_current_delivered then coalesce(v_order.collected_amount,0)::bigint else 0 end;
  v_new_cents := case when v_target_delivered then round(p_collected_amount*100)::bigint else 0 end;
  v_cash_delta := v_new_cents-v_old_cents;

  if v_order.source_system<>'cali29' then
    perform b.id
    from public.stock_balances b
    join (
      select i.product_id from public.order_items i
      where i.order_id=p_order_id and i.product_id is not null group by i.product_id
    ) i on i.product_id=b.product_id
    where b.location='driver' and b.driver_id=v_order.assigned_driver_id
    order by b.product_id for update of b;

    for v_item in
      select i.product_id,sum(i.quantity) quantity
      from public.order_items i where i.order_id=p_order_id and i.product_id is not null
      group by i.product_id order by i.product_id
    loop
      select * into v_balance from public.stock_balances b
      where b.location='driver' and b.driver_id=v_order.assigned_driver_id and b.product_id=v_item.product_id
      for update;
      if not found then raise exception 'driver_stock_balance_missing' using errcode='23514'; end if;

      if v_current_active and v_target_delivered then
        if v_balance.quantity_on_hand<v_item.quantity or v_balance.quantity_reserved<v_item.quantity then
          raise exception 'stock_reservation_invalid' using errcode='23514';
        end if;
        update public.stock_balances set quantity_on_hand=quantity_on_hand-v_item.quantity,
          quantity_reserved=quantity_reserved-v_item.quantity,updated_at=now() where id=v_balance.id;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'sale',v_item.quantity,
          'Livraison validée par l’administration · '||v_note,(select auth.uid()));
      elsif v_current_active and not v_target_active then
        if v_balance.quantity_reserved<v_item.quantity then raise exception 'reservation_state_invalid' using errcode='23514'; end if;
        update public.stock_balances set quantity_reserved=quantity_reserved-v_item.quantity,updated_at=now() where id=v_balance.id;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'release',v_item.quantity,
          'Réservation libérée après correction administrative · '||v_note,(select auth.uid()));
      elsif v_current_delivered and not v_target_delivered then
        update public.stock_balances set quantity_on_hand=quantity_on_hand+v_item.quantity,
          quantity_reserved=quantity_reserved+case when v_target_active then v_item.quantity else 0 end,
          updated_at=now() where id=v_balance.id;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'return',v_item.quantity,
          'Livraison annulée par correction administrative · '||v_note,(select auth.uid()));
        if v_target_active then
          insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
          values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'reservation',v_item.quantity,
            'Commande réaffectée après correction administrative · '||v_note,(select auth.uid()));
        end if;
      elsif not v_current_active and not v_current_delivered and v_target_active then
        if v_balance.quantity_on_hand-v_balance.quantity_reserved<v_item.quantity then
          raise exception 'insufficient_available_driver_stock' using errcode='23514';
        end if;
        update public.stock_balances set quantity_reserved=quantity_reserved+v_item.quantity,updated_at=now() where id=v_balance.id;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'reservation',v_item.quantity,
          'Réservation restaurée après correction administrative · '||v_note,(select auth.uid()));
      elsif not v_current_active and not v_current_delivered and v_target_delivered then
        if v_balance.quantity_on_hand-v_balance.quantity_reserved<v_item.quantity then
          raise exception 'insufficient_available_driver_stock' using errcode='23514';
        end if;
        update public.stock_balances set quantity_on_hand=quantity_on_hand-v_item.quantity,updated_at=now() where id=v_balance.id;
        insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
        values(v_item.product_id,v_order.assigned_driver_id,p_order_id,'sale',v_item.quantity,
          'Livraison validée par correction administrative · '||v_note,(select auth.uid()));
      end if;
    end loop;
  end if;

  if v_cash_delta<>0 then
    insert into public.cash_entries(tour_id,order_id,entry_type,amount,note,created_by,idempotency_key)
    values(v_order.tour_id,p_order_id,case when v_cash_delta>0 then 'collection' else 'adjustment' end,
      v_cash_delta,'Correction administrative de la commande #'||v_order.order_number||' · '||v_note,
      (select auth.uid()),'admin-order-status:'||p_action_id::text);
  end if;

  if v_order.status is distinct from p_status then
    -- Reopen the customer chat in CALI29 when correcting a terminal order back to an active/follow-up state.
    if v_order.status in ('delivered','cancelled') and p_status in ('assigned','in_delivery','not_delivered') then
      update public.orders set status='assigned',updated_at=now() where id=p_order_id;
    end if;
    update public.orders set status=p_status,
      collected_amount=case when v_target_delivered then v_new_cents else null end,
      non_delivery_reason=case when p_status='not_delivered' then v_note else null end,
      cancellation_reason=case when p_status='cancelled' then v_note else null end,
      cancelled_at=case when p_status='cancelled' then now() else null end,
      delivered_at=case when v_target_delivered then coalesce(v_order.delivered_at,now()) else null end,
      started_at=case when p_status='assigned' then null when p_status='in_delivery' then coalesce(v_order.started_at,now()) else v_order.started_at end,
      updated_at=now()
    where id=p_order_id;
  elsif v_target_delivered and v_cash_delta<>0 then
    update public.orders set collected_amount=v_new_cents,updated_at=now() where id=p_order_id;
  else
    return jsonb_build_object('order_id',p_order_id,'status',v_order.status,'unchanged',true);
  end if;

  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
  values(p_order_id,(select auth.uid()),'admin_status_override',v_order.status,p_status,
    jsonb_build_object('note',v_note,'collected_amount_cents',case when v_target_delivered then v_new_cents else null end,
      'previous_collected_amount_cents',case when v_current_delivered then v_old_cents else null end));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
  values((select auth.uid()),'admin_order_status_override','order',p_order_id::text,to_jsonb(v_order),
    jsonb_build_object('status',p_status,'note',v_note,'collected_amount_cents',case when v_target_delivered then v_new_cents else null end));
  insert into public.sync_actions(actor_id,action_id,entity_id,action,result)
  values((select auth.uid()),p_action_id,p_order_id,'admin_status_override',
    jsonb_build_object('order_id',p_order_id,'status',p_status));
  return jsonb_build_object('order_id',p_order_id,'status',p_status,'collected_amount_cents',case when v_target_delivered then v_new_cents else null end);
end;
$$;

revoke all on function public.admin_set_order_status(uuid,text,numeric,text,uuid) from public,anon;
grant execute on function public.admin_set_order_status(uuid,text,numeric,text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
