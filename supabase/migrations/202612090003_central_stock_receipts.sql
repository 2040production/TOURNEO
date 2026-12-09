-- Réceptionner du stock dans la réserve générale depuis l'espace admin.
-- À appliquer après 202612090002_secure_workflows.sql.
create or replace function public.receive_central_stock(
  p_product_id uuid,
  p_quantity numeric,
  p_note text default ''
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product public.products%rowtype;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'positive_quantity_required' using errcode = '22023';
  end if;

  select * into v_product
    from public.products p
    where p.id = p_product_id and p.active
    for share;
  if not found then
    raise exception 'active_product_required' using errcode = '22023';
  end if;

  insert into public.stock_balances(location, product_id, quantity_on_hand)
    values ('central', p_product_id, p_quantity)
    on conflict (product_id) where location = 'central'
    do update set quantity_on_hand = public.stock_balances.quantity_on_hand + excluded.quantity_on_hand,
                  updated_at = now();

  insert into public.stock_movements(product_id, movement_type, quantity, note, created_by)
    values (p_product_id, 'adjustment', p_quantity, coalesce(p_note, ''), (select auth.uid()));

  insert into public.audit_log(actor_id, action, entity_type, entity_id, new_data)
    values ((select auth.uid()), 'central_stock_received', 'product', p_product_id::text,
            jsonb_build_object('quantity', p_quantity, 'note', coalesce(p_note, '')));
end;
$$;

revoke all on function public.receive_central_stock(uuid, numeric, text) from public, anon;
grant execute on function public.receive_central_stock(uuid, numeric, text) to authenticated;
