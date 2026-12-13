begin;

alter table public.cali29_confirmed_orders
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by uuid references public.profiles(id),
  add column if not exists archive_reason text;

do $$ begin
  alter table public.cali29_confirmed_orders
    add constraint cali29_confirmed_orders_archive_audit_check
    check (
      archived_at is null
      or (archived_by is not null and nullif(btrim(archive_reason), '') is not null)
    );
exception when duplicate_object then null;
end $$;

create index if not exists cali29_confirmed_orders_active_inbox_idx
  on public.cali29_confirmed_orders(received_at desc)
  where archived_at is null;

create or replace function public.admin_archive_cali29_order(
  p_order_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.cali29_confirmed_orders%rowtype;
  v_next_status text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception 'archive_reason_required' using errcode = '22023';
  end if;

  select * into v_order from public.cali29_confirmed_orders
  where id = p_order_id for update;
  if not found then raise exception 'cali29_order_not_found' using errcode = 'P0002'; end if;
  if v_order.archived_at is not null then
    if v_order.archive_reason = v_reason then
      return jsonb_build_object('id', v_order.id, 'archived', true, 'duplicate', true);
    end if;
    raise exception 'cali29_order_already_archived' using errcode = '23514';
  end if;
  if v_order.operational_order_id is not null or v_order.linked_tourneo_order_id is not null
     or v_order.workflow_status in ('assigned', 'in_delivery', 'delivered', 'not_delivered') then
    raise exception 'cali29_order_already_operational' using errcode = '23514';
  end if;
  if v_order.workflow_status not in ('pending', 'validated', 'refused', 'cancelled') then
    raise exception 'cali29_order_not_archivable' using errcode = '23514';
  end if;

  v_next_status := case
    when v_order.workflow_status = 'pending' then 'refused'
    when v_order.workflow_status = 'validated' then 'cancelled'
    else v_order.workflow_status
  end;

  update public.cali29_confirmed_orders
  set workflow_status = v_next_status,
      refusal_reason = case when v_order.workflow_status in ('pending', 'validated')
        then v_reason else refusal_reason end,
      archived_at = now(),
      archived_by = (select auth.uid()),
      archive_reason = v_reason
  where id = p_order_id;

  if v_order.workflow_status in ('pending', 'validated') then
    insert into public.cali29_status_sync_outbox(external_reference, operational_order_id, status, event_key)
    values (v_order.external_reference, null, 'rejected',
      'tourneo_inbox_archive:' || v_order.id::text || ':' || v_next_status)
    on conflict (event_key) do nothing;
  end if;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, old_data, new_data)
  values ((select auth.uid()), 'cali29_order_archived', 'cali29_confirmed_order', p_order_id::text,
    to_jsonb(v_order),
    jsonb_build_object('workflow_status', v_next_status, 'reason', v_reason, 'archived_at', now()));

  return jsonb_build_object('id', p_order_id, 'archived', true, 'status', v_next_status);
end;
$$;

revoke all on function public.admin_archive_cali29_order(uuid, text) from public, anon;
grant execute on function public.admin_archive_cali29_order(uuid, text) to authenticated;

notify pgrst, 'reload schema';
commit;

