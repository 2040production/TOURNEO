begin;

-- Libère les réservations laissées par les anciennes commandes CALI29 annulées.
-- Le livreur peut avoir été retiré de orders lors de l’annulation : on retrouve
-- donc le propriétaire de chaque réservation dans stock_movements.
create or replace function public._release_cancelled_cali29_order_reservations(
  p_order_id uuid,
  p_actor_id uuid default null
) returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.orders%rowtype;
  v_item record;
  v_driver record;
  v_balance public.stock_balances%rowtype;
  v_open numeric;
  v_release numeric;
  v_total numeric := 0;
begin
  select * into v_order from public.orders where id=p_order_id for update;
  if not found or v_order.source_system<>'cali29' or v_order.status<>'cancelled' then
    return 0;
  end if;

  for v_item in
    select product_id
    from public.order_items where order_id=v_order.id and product_id is not null
    group by product_id order by product_id
  loop
    -- Une vente indique qu’une livraison a déjà consommé la réservation.
    if exists(select 1 from public.stock_movements sm
      where sm.order_id=v_order.id and sm.product_id=v_item.product_id
        and sm.movement_type='sale') then
      continue;
    end if;

    for v_driver in
      select distinct sm.driver_id
      from public.stock_movements sm
      where sm.order_id=v_order.id and sm.product_id=v_item.product_id
        and sm.driver_id is not null and sm.movement_type='reservation'
      order by sm.driver_id
    loop
      select greatest(0,
        coalesce(sum(sm.quantity) filter(where sm.movement_type='reservation'),0)
        - coalesce(sum(sm.quantity) filter(where sm.movement_type='release'),0))
      into v_open
      from public.stock_movements sm
      where sm.order_id=v_order.id and sm.product_id=v_item.product_id
        and sm.driver_id=v_driver.driver_id;
      if v_open<=0 then continue; end if;

      select * into v_balance from public.stock_balances
      where location='driver' and driver_id=v_driver.driver_id
        and product_id=v_item.product_id for update;
      if not found then continue; end if;
      v_release:=least(v_open,v_balance.quantity_reserved);
      if v_release<=0 then continue; end if;

      update public.stock_balances
      set quantity_reserved=quantity_reserved-v_release,updated_at=now()
      where id=v_balance.id;
      insert into public.stock_movements(product_id,driver_id,order_id,movement_type,quantity,note,created_by)
      values(v_item.product_id,v_driver.driver_id,v_order.id,'release',v_release,
        'Réservation libérée après annulation d’une commande CALI29',p_actor_id);
      v_total:=v_total+v_release;
    end loop;
  end loop;
  return v_total;
end;
$$;
revoke all on function public._release_cancelled_cali29_order_reservations(uuid,uuid) from public,anon,authenticated;

-- Répare dès l’application les annulations historiques, avec un mouvement
-- release conservé par commande et par livreur. Cette opération est idempotente.
do $$
declare
  v_order record;
begin
  for v_order in
    select id from public.orders where source_system='cali29' and status='cancelled' order by id
  loop
    perform public._release_cancelled_cali29_order_reservations(v_order.id,null);
  end loop;
end;
$$;

create or replace function public.admin_release_terminal_cali29_reservations()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_order record;
  v_released numeric := 0;
  v_orders integer := 0;
  v_amount numeric;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  for v_order in
    select id from public.orders
    where source_system='cali29' and status='cancelled'
    order by updated_at,id
  loop
    v_amount:=public._release_cancelled_cali29_order_reservations(v_order.id,(select auth.uid()));
    if v_amount>0 then
      v_released:=v_released+v_amount;
      v_orders:=v_orders+1;
    end if;
  end loop;
  return jsonb_build_object('orders_repaired',v_orders,'released_quantity',v_released);
end;
$$;
revoke all on function public.admin_release_terminal_cali29_reservations() from public,anon;
grant execute on function public.admin_release_terminal_cali29_reservations() to authenticated;

-- Filet de sécurité idempotent : les RPC existantes posent déjà un mouvement
-- release, cette fonction n’intervient donc que si une réservation subsiste.
create or replace function public.release_cali29_reservation_on_cancel()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status is distinct from new.status and new.status='cancelled'
     and new.source_system='cali29' then
    perform public._release_cancelled_cali29_order_reservations(new.id,(select auth.uid()));
  end if;
  return new;
end;
$$;
revoke all on function public.release_cali29_reservation_on_cancel() from public,anon,authenticated;
drop trigger if exists orders_release_cali29_reservation_on_cancel on public.orders;
create trigger orders_release_cali29_reservation_on_cancel
  after update of status on public.orders
  for each row execute function public.release_cali29_reservation_on_cancel();

notify pgrst,'reload schema';
commit;
