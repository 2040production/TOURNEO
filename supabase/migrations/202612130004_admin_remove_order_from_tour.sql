begin;

create or replace function public.admin_remove_order_from_tour(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_tour public.tours%rowtype;
  v_item record;
  v_reference text;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found or v_order.tour_id is null or v_order.assigned_driver_id is null then
    raise exception 'order_not_in_tour' using errcode = '22023';
  end if;
  if v_order.status <> 'assigned' then
    raise exception 'order_delivery_started' using errcode = '22023';
  end if;

  select * into v_tour from public.tours where id = v_order.tour_id for update;
  if not found or v_tour.status not in ('planned', 'in_progress') then
    raise exception 'tour_not_editable' using errcode = '22023';
  end if;
  if v_order.source_system not in ('tourneo', 'cali29') then
    raise exception 'unsupported_order_source' using errcode = '22023';
  end if;

  if v_order.source_system = 'tourneo' then
    perform b.id
    from public.stock_balances b
    join public.order_items i on i.product_id = b.product_id
    where i.order_id = p_order_id
      and b.location = 'driver'
      and b.driver_id = v_order.assigned_driver_id
    order by b.driver_id, b.product_id
    for update of b;

    for v_item in
      select i.product_id, sum(i.quantity) as quantity
      from public.order_items i
      where i.order_id = p_order_id and i.product_id is not null
      group by i.product_id
      order by i.product_id
    loop
      update public.stock_balances b
      set quantity_reserved = b.quantity_reserved - v_item.quantity,
          updated_at = now()
      where b.location = 'driver'
        and b.driver_id = v_order.assigned_driver_id
        and b.product_id = v_item.product_id
        and b.quantity_reserved >= v_item.quantity;
      if not found then
        raise exception 'reservation_state_invalid' using errcode = '23514';
      end if;

      insert into public.stock_movements(product_id, driver_id, order_id, movement_type, quantity, note, created_by)
      values (v_item.product_id, v_order.assigned_driver_id, p_order_id, 'release', v_item.quantity,
        'Commande retirée de la tournée par l’administration', (select auth.uid()));
    end loop;
  end if;

  update public.orders
  set status = 'pending', assigned_driver_id = null, tour_id = null, updated_at = now()
  where id = p_order_id;

  insert into public.order_events(order_id, actor_id, action, old_status, new_status, details)
  values (p_order_id, (select auth.uid()), 'removed_from_tour', v_order.status, 'pending',
    jsonb_build_object('previous_tour_id', v_order.tour_id, 'previous_driver_id', v_order.assigned_driver_id));

  if v_order.source_system = 'cali29' then
    v_reference := nullif(btrim(v_order.external_reference), '');
  else
    select c.external_reference into v_reference
    from public.cali29_confirmed_orders c
    where c.operational_order_id = p_order_id or c.linked_tourneo_order_id = p_order_id
    order by (c.operational_order_id = p_order_id) desc
    limit 1;
  end if;

  if v_order.source_system = 'cali29' and v_reference is null then
    raise exception 'cali29_reference_missing' using errcode = '23514';
  end if;

  if v_reference is not null then
    update public.cali29_confirmed_orders c
    set workflow_status = 'validated'
    where c.external_reference = v_reference;

    insert into public.cali29_status_sync_outbox(external_reference, operational_order_id, status, event_key)
    values (v_reference, p_order_id, 'confirmed', v_reference || ':unassigned:' || gen_random_uuid()::text)
    on conflict (event_key) do nothing;
  end if;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, old_data, new_data)
  values ((select auth.uid()), 'order_removed_from_tour', 'order', p_order_id::text, to_jsonb(v_order),
    jsonb_build_object('status', 'pending', 'tour_id', null, 'assigned_driver_id', null,
      'previous_tour_id', v_order.tour_id, 'previous_driver_id', v_order.assigned_driver_id));
end;
$$;

revoke all on function public.admin_remove_order_from_tour(uuid) from public, anon;
grant execute on function public.admin_remove_order_from_tour(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
