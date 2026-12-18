begin;

create or replace function public.guard_collaborator_delivery() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.source_system='collaborator' then
    if new.source_system is distinct from old.source_system
       or new.collaborator_request_id is distinct from old.collaborator_request_id then
      raise exception 'collaborator_delivery_locked';
    end if;
    -- Administrative reassignment is allowed only before delivery begins.
    if (select public.is_admin()) and not exists (
      select 1 from public.collaborator_delivery_declarations d where d.order_id=old.id
    ) and (
      (old.status='assigned' and new.status='pending' and new.assigned_driver_id is null and new.tour_id is null)
      or (old.status='pending' and new.status='assigned' and old.assigned_driver_id is null
          and old.tour_id is null and new.assigned_driver_id is not null and new.tour_id is not null)
    ) then return new; end if;
    if new.assigned_driver_id is distinct from old.assigned_driver_id
       or new.tour_id is distinct from old.tour_id then raise exception 'collaborator_delivery_locked'; end if;
    if not (old.status='assigned' and new.status='in_delivery') then
      if not (old.status='in_delivery' and new.status='delivered' and exists(
        select 1 from public.collaborator_delivery_declarations d where d.order_id=old.id and d.status='approved'
      )) then raise exception 'collaborator_delivery_review_required'; end if;
    end if;
  end if;
  return new;
end $$;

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
  if v_order.source_system not in ('tourneo', 'cali29', 'collaborator') then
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
  elsif v_order.source_system = 'tourneo' then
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

create or replace function public.admin_dispatch_collaborator_request(p_request uuid,p_driver uuid,p_tour uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare r public.collaborator_requests%rowtype; t public.tours%rowtype;
        o public.orders%rowtype; oid uuid; n text;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into r from public.collaborator_requests where id=p_request for update;
  if not found or r.status<>'approved' or r.entry_id is null then raise exception 'request_not_approved'; end if;
  if not exists(select 1 from public.profiles where id=p_driver and role='driver' and active) then raise exception 'active_driver_required'; end if;
  select * into t from public.tours where id=p_tour and driver_id=p_driver for update;
  if not found or t.status not in ('planned','in_progress') then raise exception 'invalid_tour'; end if;
  if nullif(btrim(r.address),'') is null then raise exception 'address_required'; end if;
  select * into o from public.orders where collaborator_request_id=p_request for update;
  if found then
    if o.status='assigned' and o.assigned_driver_id=p_driver and o.tour_id=p_tour then return o.id; end if;
    if o.status<>'pending' or o.assigned_driver_id is not null or o.tour_id is not null then
      raise exception 'order_not_assignable';
    end if;
    update public.orders set status='assigned',assigned_driver_id=p_driver,tour_id=p_tour,updated_at=now() where id=o.id;
    oid:=o.id;
  else
    select full_name into n from public.profiles where id=r.collaborator_id;
    insert into public.orders(customer_name,address,status,assigned_driver_id,tour_id,expected_total,source_system,collaborator_request_id,created_by)
    values(n,r.address,'assigned',p_driver,p_tour,r.amount_cents,'collaborator',r.id,(select auth.uid())) returning id into oid;
    insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
    select oid,(i->>'product_id')::uuid,i->>'name',i->>'unit',(i->>'quantity')::numeric,
      round((i->>'unit_price_cents')::numeric)::bigint from jsonb_array_elements(r.items) i;
  end if;
  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
  values(oid,(select auth.uid()),'assigned',case when o.id is null then null else 'pending' end,'assigned',
    jsonb_build_object('driver_id',p_driver,'tour_id',p_tour,'request_id',r.id));
  return oid;
end $$;

revoke all on function public.admin_remove_order_from_tour(uuid),
 public.admin_dispatch_collaborator_request(uuid,uuid,uuid) from public,anon;
grant execute on function public.admin_remove_order_from_tour(uuid),
 public.admin_dispatch_collaborator_request(uuid,uuid,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
