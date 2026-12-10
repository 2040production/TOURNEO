-- Link a manually re-entered TOURNEO order to the original CALI29 order.
-- The CALI29 order id is a reference, never an authentication token.
begin;

alter table public.orders
  add column if not exists cali29_order_reference text;

create unique index if not exists orders_cali29_order_reference_uidx
  on public.orders(cali29_order_reference)
  where cali29_order_reference is not null;

alter table public.cali29_confirmed_orders
  add column if not exists linked_tourneo_order_id uuid;

do $$ begin
  alter table public.cali29_confirmed_orders
    add constraint cali29_confirmed_orders_linked_tourneo_order_id_fkey
    foreign key (linked_tourneo_order_id)
    references public.orders(id) on delete restrict;
exception when duplicate_object then null;
end $$;

create unique index if not exists cali29_confirmed_orders_linked_tourneo_order_uidx
  on public.cali29_confirmed_orders(linked_tourneo_order_id)
  where linked_tourneo_order_id is not null;

create or replace function public.link_cali29_order_to_tourneo(
  p_cali29_order_id uuid,
  p_tourneo_order_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cali public.cali29_confirmed_orders%rowtype;
  v_tourneo public.orders%rowtype;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;

  select * into v_cali
  from public.cali29_confirmed_orders
  where id = p_cali29_order_id
  for update;
  if not found then
    raise exception 'cali29_order_not_found' using errcode = 'P0002';
  end if;

  select * into v_tourneo
  from public.orders
  where id = p_tourneo_order_id and source_system = 'tourneo'
  for update;
  if not found then
    raise exception 'tourneo_order_not_found' using errcode = 'P0002';
  end if;
  if v_tourneo.status in ('delivered', 'cancelled') then
    raise exception 'tourneo_order_already_closed' using errcode = '23514';
  end if;
  if v_tourneo.cali29_order_reference is not null
    and v_tourneo.cali29_order_reference <> v_cali.external_reference then
    raise exception 'tourneo_order_already_linked' using errcode = '23505';
  end if;
  if v_cali.linked_tourneo_order_id is not null
    and v_cali.linked_tourneo_order_id <> p_tourneo_order_id then
    raise exception 'cali29_order_already_linked' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.orders o
    where o.source_system = 'cali29'
      and o.external_reference = v_cali.external_reference
      and o.id <> p_tourneo_order_id
  ) then
    raise exception 'cali29_order_already_imported' using errcode = '23505';
  end if;

  update public.orders
  set cali29_order_reference = v_cali.external_reference
  where id = p_tourneo_order_id;

  update public.cali29_confirmed_orders
  set linked_tourneo_order_id = p_tourneo_order_id,
      status = 'manually_entered',
      manually_entered_at = coalesce(manually_entered_at, now()),
      manually_entered_by = coalesce(manually_entered_by, (select auth.uid()))
  where id = p_cali29_order_id;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, old_data, new_data)
  values (
    (select auth.uid()),
    'cali29_order_linked_to_tourneo',
    'cali29_confirmed_order',
    p_cali29_order_id::text,
    jsonb_build_object('linked_tourneo_order_id', v_cali.linked_tourneo_order_id),
    jsonb_build_object(
      'linked_tourneo_order_id', p_tourneo_order_id,
      'external_reference', v_cali.external_reference
    )
  );

  return jsonb_build_object(
    'cali29_order_id', p_cali29_order_id,
    'tourneo_order_id', p_tourneo_order_id,
    'external_reference', v_cali.external_reference
  );
end;
$$;

revoke all on function public.link_cali29_order_to_tourneo(uuid, uuid) from public, anon;
grant execute on function public.link_cali29_order_to_tourneo(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
