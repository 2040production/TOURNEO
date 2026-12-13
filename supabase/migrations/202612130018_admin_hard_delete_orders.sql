begin;

-- Suppression définitive réservée à l'administration. Les écritures déjà
-- comptabilisées restent dans les journaux, détachées de la commande.
create or replace function public.admin_delete_order(
  p_order_id uuid default null,
  p_cali29_order_id uuid default null,
  p_confirm_reference text default '',
  p_reason text default ''
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_cali public.cali29_confirmed_orders%rowtype;
  v_order_id uuid := p_order_id;
  v_cali_id uuid := p_cali29_order_id;
  v_reference text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_item record;
  v_has_order boolean := false;
  v_has_cali boolean := false;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  if (p_order_id is null) = (p_cali29_order_id is null) then
    raise exception 'select_exactly_one_order' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception 'delete_reason_required' using errcode = '22023';
  end if;
  if p_confirm_reference is null or char_length(p_confirm_reference) > 120 then
    raise exception 'delete_confirmation_required' using errcode = '22023';
  end if;

  if v_cali_id is not null then
    select * into v_cali from public.cali29_confirmed_orders c
    where c.id = v_cali_id for update;
    if not found then raise exception 'cali29_order_not_found' using errcode = 'P0002'; end if;
    v_has_cali := true;
    v_order_id := coalesce(v_cali.operational_order_id, v_cali.linked_tourneo_order_id);
  else
    select * into v_order from public.orders o where o.id = v_order_id for update;
    if not found then raise exception 'order_not_found' using errcode = 'P0002'; end if;
    v_has_order := true;
    select * into v_cali from public.cali29_confirmed_orders c
    where c.operational_order_id = v_order_id or c.linked_tourneo_order_id = v_order_id
    order by c.received_at desc limit 1 for update;
    v_has_cali := found;
    if v_has_cali then v_cali_id := v_cali.id; end if;
  end if;

  if v_order_id is not null and not v_has_order then
    select * into v_order from public.orders o where o.id = v_order_id for update;
    v_has_order := found;
  end if;
  if v_has_order then
    v_reference := v_order.order_number::text;
    if v_has_cali and p_confirm_reference <> v_cali.external_reference
       and p_confirm_reference <> v_reference then
      raise exception 'delete_confirmation_mismatch' using errcode = '22023';
    end if;
    if not v_has_cali and p_confirm_reference <> v_reference then
      raise exception 'delete_confirmation_mismatch' using errcode = '22023';
    end if;

    -- Une commande affectée non terminée libère sa réservation avant retrait.
    if v_order.status in ('assigned', 'in_delivery') and v_order.assigned_driver_id is not null then
      for v_item in
        select i.product_id, sum(i.quantity) as quantity
        from public.order_items i
        where i.order_id = v_order_id and i.product_id is not null
        group by i.product_id order by i.product_id
      loop
        update public.stock_balances b
        set quantity_reserved = b.quantity_reserved - v_item.quantity,
            updated_at = now()
        where b.location = 'driver'
          and b.driver_id = v_order.assigned_driver_id
          and b.product_id = v_item.product_id
          and b.quantity_reserved >= v_item.quantity;
        if not found then
          raise exception 'order_reservation_inconsistent' using errcode = '23514';
        end if;
        insert into public.stock_movements(product_id, driver_id, order_id, movement_type, quantity, note, created_by)
        values (v_item.product_id, v_order.assigned_driver_id, null, 'release', v_item.quantity,
          'Réservation libérée après suppression admin de la commande #' || v_order.order_number || ' · ' || v_reason,
          (select auth.uid()));
      end loop;
    end if;

    -- On conserve les mouvements financiers et de stock comme historique comptable.
    update public.stock_movements set order_id = null where order_id = v_order_id;
    update public.cash_entries set order_id = null where order_id = v_order_id;
    delete from public.order_events where order_id = v_order_id;
    delete from public.cali29_status_sync_outbox
    where operational_order_id = v_order_id
       or (v_has_cali and external_reference = v_cali.external_reference);
    delete from public.sync_actions where entity_id = v_order_id;
  else
    if not v_has_cali then raise exception 'order_not_found' using errcode = 'P0002'; end if;
    v_reference := v_cali.external_reference;
    if p_confirm_reference <> v_reference then
      raise exception 'delete_confirmation_mismatch' using errcode = '22023';
    end if;
    delete from public.cali29_status_sync_outbox where external_reference = v_reference;
  end if;

  if v_has_cali then
    delete from public.audit_log where entity_type = 'cali29_confirmed_order' and entity_id = v_cali_id::text;
    delete from public.cali29_confirmed_orders where id = v_cali_id;
  end if;
  if v_has_order then
    delete from public.audit_log where entity_type = 'order' and entity_id = v_order_id::text;
    delete from public.orders where id = v_order_id;
  end if;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, old_data, new_data)
  values ((select auth.uid()), 'admin_order_hard_deleted', 'deleted_order', v_reference,
    jsonb_build_object('order_number', case when v_has_order then v_order.order_number else null end,
      'cali29_reference', case when v_has_cali then v_cali.external_reference else null end),
    jsonb_build_object('reason', v_reason, 'deleted_at', now(), 'stock_and_cash_ledger_preserved', v_has_order));

  return jsonb_build_object('deleted', true, 'reference', v_reference,
    'tourneo_order_deleted', v_has_order, 'cali29_order_deleted', v_has_cali);
end;
$$;

revoke all on function public.admin_delete_order(uuid, uuid, text, text) from public, anon;
grant execute on function public.admin_delete_order(uuid, uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
commit;
