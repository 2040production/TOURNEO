-- Permet à l'administration de corriger le stock d'un livreur avec historique.
-- Le stock réservé à des commandes ne peut jamais être retiré.
begin;

create or replace function public.admin_adjust_driver_stock(
  p_driver_id uuid,
  p_product_id uuid,
  p_delta numeric,
  p_note text,
  p_action_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_balance public.stock_balances%rowtype;
  v_result jsonb;
  v_note text := nullif(btrim(coalesce(p_note,'')), '');
  v_new_quantity numeric(12,3);
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if p_action_id is null then raise exception 'action_id_required' using errcode='22023'; end if;
  if p_driver_id is null or p_product_id is null or p_delta is null or p_delta=0 then
    raise exception 'stock_adjustment_fields_required' using errcode='22023';
  end if;
  if v_note is null then raise exception 'stock_adjustment_note_required' using errcode='22023'; end if;
  if not exists(select 1 from public.profiles where id=p_driver_id and role='driver') then
    raise exception 'driver_not_found' using errcode='22023';
  end if;
  if not exists(select 1 from public.products where id=p_product_id) then
    raise exception 'product_not_found' using errcode='22023';
  end if;

  select result into v_result from public.sync_actions
    where actor_id=(select auth.uid()) and action_id=p_action_id;
  if found then return v_result; end if;

  insert into public.stock_balances(location,driver_id,product_id,quantity_on_hand)
    values('driver',p_driver_id,p_product_id,0)
    on conflict (driver_id,product_id) where location='driver' do nothing;
  select * into v_balance from public.stock_balances
    where location='driver' and driver_id=p_driver_id and product_id=p_product_id for update;
  if not found then raise exception 'driver_stock_balance_missing' using errcode='23503'; end if;

  v_new_quantity:=v_balance.quantity_on_hand+p_delta;
  if v_new_quantity<0 then raise exception 'driver_stock_would_be_negative' using errcode='23514'; end if;
  if v_new_quantity<v_balance.quantity_reserved then
    raise exception 'stock_adjustment_below_reserved' using errcode='23514';
  end if;

  update public.stock_balances set quantity_on_hand=v_new_quantity,updated_at=now() where id=v_balance.id;
  insert into public.stock_movements(product_id,driver_id,movement_type,quantity,note,created_by)
    values(p_product_id,p_driver_id,'adjustment',abs(p_delta),
      'Correction administrative ('||case when p_delta>0 then '+' else '−' end||trim(to_char(abs(p_delta),'FM999999999990.999'))||') · '||v_note,
      (select auth.uid()));

  v_result:=jsonb_build_object('driver_id',p_driver_id,'product_id',p_product_id,
    'delta',p_delta,'quantity_on_hand',v_new_quantity,'quantity_reserved',v_balance.quantity_reserved);
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
    values((select auth.uid()),'driver_stock_adjusted','driver_stock',p_driver_id::text,
      jsonb_build_object('product_id',p_product_id,'quantity_on_hand',v_balance.quantity_on_hand,
        'quantity_reserved',v_balance.quantity_reserved),v_result||jsonb_build_object('note',v_note));
  insert into public.sync_actions(actor_id,action_id,entity_id,action,result)
    values((select auth.uid()),p_action_id,p_driver_id,'admin_adjust_driver_stock',v_result);
  return v_result;
end;
$$;

revoke all on function public.admin_adjust_driver_stock(uuid,uuid,numeric,text,uuid) from public,anon;
grant execute on function public.admin_adjust_driver_stock(uuid,uuid,numeric,text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
