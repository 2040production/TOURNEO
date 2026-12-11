begin;

-- Pré-vérification : cette migration vise le schéma historique TOURNEO V3,
-- après les migrations 202612090001 à 202612100009.
do $$
begin
  if to_regclass('public.tour_closures') is null
     or to_regclass('public.tours') is null
     or to_regclass('public.cash_entries') is null
     or to_regclass('public.audit_log') is null
     or to_regclass('public.order_events') is null
     or to_regclass('public.orders') is null
     or to_regclass('public.order_items') is null
     or to_regclass('public.products') is null then
    raise exception 'SCHEMA_INCOMPATIBLE: une ou plusieurs tables TOURNEO V3 sont absentes';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'cash_entries'
      and column_name = 'driver_id'
  ) then
    raise exception 'SCHEMA_INCOMPATIBLE: public.cash_entries.driver_id est absent (migration de gestion de caisse manquante)';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tour_closures'
      and column_name = 'actual_cash' and data_type = 'bigint'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tour_closures'
      and column_name = 'expected_cash' and data_type = 'bigint'
  ) then
    raise exception 'SCHEMA_INCOMPATIBLE: les montants de clôture ne sont pas stockés en centimes bigint';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'cash_entries'
      and column_name = 'amount' and data_type = 'bigint'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'orders'
      and column_name = 'expected_total' and data_type = 'bigint'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'order_items'
      and column_name = 'unit_price' and data_type = 'bigint'
  ) then
    raise exception 'SCHEMA_INCOMPATIBLE: certains montants ne sont pas stockés en centimes bigint';
  end if;
end;
$$;

-- Conserver séparément le montant déclaré par le livreur et celui reçu par l'admin.
alter table public.tour_closures
  add column if not exists received_cash bigint;

alter table public.tour_closures
  drop constraint if exists tour_closures_received_cash_check;

alter table public.tour_closures
  add constraint tour_closures_received_cash_check
  check (received_cash is null or received_cash >= 0);

create or replace function public.review_tour_closure(
  p_closure_id uuid,
  p_approved boolean,
  p_note text default '',
  p_received_amount numeric default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_closure public.tour_closures%rowtype;
  v_received_cents bigint;
  v_balance_cents bigint;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  if p_approved is null then
    raise exception 'review_decision_required' using errcode = '22023';
  end if;
  if p_approved and (p_received_amount is null or p_received_amount < 0) then
    raise exception 'valid_received_amount_required' using errcode = '22023';
  end if;

  -- Verrouille la clôture pour empêcher une double validation.
  select * into v_closure
  from public.tour_closures c
  where c.id = p_closure_id
  for update;

  if not found or v_closure.status <> 'submitted' then
    raise exception 'closure_not_reviewable' using errcode = '22023';
  end if;

  -- Conserve le verrou du profil : il sérialise la remise avec les autres
  -- opérations de caisse et de rémunération du même livreur.
  perform 1
  from public.profiles p
  where p.id = v_closure.driver_id
  for update;

  if not found then
    raise exception 'driver_not_found' using errcode = '22023';
  end if;

  if p_approved then
    v_received_cents := round(p_received_amount * 100)::bigint;

    -- Ne pas accepter une remise supérieure à la caisse théorique du livreur.
    select coalesce(sum(
      case
        when c.entry_type in ('collection', 'adjustment') then c.amount
        else -abs(c.amount)
      end
    ), 0)::bigint
    into v_balance_cents
    from public.cash_entries c
    where c.driver_id = v_closure.driver_id;

    if v_received_cents > v_balance_cents then
      raise exception 'insufficient_driver_cash' using errcode = '23514';
    end if;

    update public.tour_closures c
    set status = 'approved',
        received_cash = v_received_cents,
        reviewer_note = coalesce(p_note, ''),
        reviewed_by = (select auth.uid()),
        reviewed_at = now()
    where c.id = p_closure_id;

    if v_received_cents > 0 then
      insert into public.cash_entries(
        tour_id, driver_id, entry_type, amount, note, created_by
      )
      values (
        v_closure.tour_id,
        v_closure.driver_id,
        'remittance',
        v_received_cents,
        'Remise reçue et validée par l’administrateur',
        (select auth.uid())
      );
    end if;
  else
    update public.tour_closures c
    set status = 'rejected',
        received_cash = null,
        reviewer_note = coalesce(p_note, ''),
        reviewed_by = (select auth.uid()),
        reviewed_at = now()
    where c.id = p_closure_id;
  end if;

  update public.tours t
  set status = case when p_approved then 'closed' else 'in_progress' end,
      closed_at = case when p_approved then coalesce(t.closed_at, now()) else null end,
      updated_at = now()
  where t.id = v_closure.tour_id;

  insert into public.audit_log(
    actor_id, action, entity_type, entity_id, old_data, new_data
  )
  values (
    (select auth.uid()),
    'tour_closure_reviewed',
    'tour_closure',
    p_closure_id::text,
    to_jsonb(v_closure),
    jsonb_build_object(
      'approved', p_approved,
      'note', coalesce(p_note, ''),
      'driver_declared_cash_cents', v_closure.actual_cash,
      'received_cash_cents', case when p_approved then v_received_cents else null end,
      'driver_cash_balance_before_cents', case when p_approved then v_balance_cents else null end
    )
  );
end;
$$;

revoke all on function public.review_tour_closure(uuid, boolean, text, numeric) from public, anon;
grant execute on function public.review_tour_closure(uuid, boolean, text, numeric) to authenticated;

-- Le total transmis par le navigateur n'est plus une source de vérité.
-- Le total est recalculé en centimes à partir des lignes enregistrées.
create or replace function public.create_order_with_items(
  p_customer_name text,
  p_address text,
  p_instructions text,
  p_expected_total numeric,
  p_items jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_item jsonb;
  v_product public.products%rowtype;
  v_quantity numeric(12,3);
  v_price numeric(12,2);
  v_total_cents bigint := 0;
  v_line_price_cents bigint;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;

  if nullif(trim(coalesce(p_customer_name, '')), '') is null
     or nullif(trim(coalesce(p_address, '')), '') is null then
    raise exception 'invalid_order' using errcode = '22023';
  end if;

  if p_items is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'invalid_order_items' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) = 0 then
    raise exception 'order_items_required' using errcode = '22023';
  end if;

  insert into public.orders(
    customer_name, address, instructions, expected_total, created_by
  )
  values (
    trim(p_customer_name),
    trim(p_address),
    coalesce(p_instructions, ''),
    0,
    (select auth.uid())
  )
  returning id into v_order_id;

  for v_item in select value from jsonb_array_elements(p_items) loop
    begin
      v_quantity := nullif(v_item->>'quantity', '')::numeric;
      v_price := nullif(v_item->>'unit_price', '')::numeric;
    exception when others then
      raise exception 'invalid_order_item' using errcode = '22023';
    end;

    if v_quantity is null or v_quantity <= 0
       or v_price is null or v_price < 0 then
      raise exception 'invalid_order_item' using errcode = '22023';
    end if;

    select * into v_product
    from public.products p
    where p.id = (v_item->>'product_id')::uuid
      and p.active
    for share;

    if not found then
      raise exception 'invalid_order_item' using errcode = '22023';
    end if;

    v_line_price_cents := round(v_price * 100)::bigint;
    v_total_cents := v_total_cents
      + round(v_quantity * v_line_price_cents)::bigint;

    insert into public.order_items(
      order_id, product_id, product_name, unit, quantity, unit_price
    )
    values (
      v_order_id,
      v_product.id,
      v_product.name,
      v_product.unit,
      v_quantity,
      v_line_price_cents
    );
  end loop;

  update public.orders
  set expected_total = v_total_cents,
      updated_at = now()
  where id = v_order_id;

  insert into public.order_events(
    order_id, actor_id, action, new_status, details
  )
  values (
    v_order_id,
    (select auth.uid()),
    'created',
    'pending',
    jsonb_build_object(
      'items_count', jsonb_array_length(p_items),
      'total_cents', v_total_cents
    )
  );

  insert into public.audit_log(
    actor_id, action, entity_type, entity_id, new_data
  )
  values (
    (select auth.uid()),
    'order_created',
    'order',
    v_order_id::text,
    jsonb_build_object(
      'expected_total_cents', v_total_cents,
      'items', p_items
    )
  );

  return v_order_id;
end;
$$;

revoke all on function public.create_order_with_items(text, text, text, numeric, jsonb) from public, anon;
grant execute on function public.create_order_with_items(text, text, text, numeric, jsonb) to authenticated;

commit;
