-- Keep every Tourneo order update independent of the removed duplicate
-- cali29_order_reference column. The inbox relation is authoritative.
begin;

create or replace function public.enqueue_cali29_order_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reference text;
  v_customer_status text;
begin
  if new.status is not distinct from old.status then return new; end if;

  if new.source_system = 'cali29' then
    v_reference := nullif(btrim(new.external_reference), '');
  else
    select c.external_reference into v_reference
    from public.cali29_confirmed_orders c
    where c.operational_order_id = new.id
       or c.linked_tourneo_order_id = new.id
    order by (c.operational_order_id = new.id) desc
    limit 1;
  end if;
  if v_reference is null then return new; end if;

  v_customer_status := case new.status
    when 'assigned' then 'preparing'
    when 'in_delivery' then 'shipped'
    when 'delivered' then 'completed'
    when 'not_delivered' then 'not_delivered'
    when 'cancelled' then 'cancelled'
    else null
  end;
  if v_customer_status is not null then
    insert into public.cali29_status_sync_outbox(external_reference, operational_order_id, status, event_key)
    values (
      v_reference,
      new.id,
      v_customer_status,
      v_reference || ':' || new.status || ':' || coalesce(new.updated_at::text, now()::text)
    )
    on conflict (event_key) do nothing;
  end if;
  return new;
end;
$$;

create or replace function public.sync_cali29_inbox_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reference text;
  v_workflow_status text;
begin
  if new.status is not distinct from old.status then return new; end if;

  if new.source_system = 'cali29' then
    v_reference := nullif(btrim(new.external_reference), '');
  else
    select c.external_reference into v_reference
    from public.cali29_confirmed_orders c
    where c.operational_order_id = new.id
       or c.linked_tourneo_order_id = new.id
    order by (c.operational_order_id = new.id) desc
    limit 1;
  end if;
  if v_reference is null then return new; end if;

  v_workflow_status := case new.status
    when 'assigned' then 'assigned'
    when 'in_delivery' then 'in_delivery'
    when 'delivered' then 'delivered'
    when 'not_delivered' then 'not_delivered'
    when 'cancelled' then 'cancelled'
    else null
  end;
  if v_workflow_status is not null then
    update public.cali29_confirmed_orders
    set workflow_status = v_workflow_status,
        operational_order_id = new.id,
        linked_tourneo_order_id = new.id
    where external_reference = v_reference;
  end if;
  return new;
end;
$$;

drop trigger if exists cali29_order_status_outbox on public.orders;
create trigger cali29_order_status_outbox
after update of status on public.orders
for each row execute function public.enqueue_cali29_order_status();

drop trigger if exists cali29_order_inbox_status on public.orders;
create trigger cali29_order_inbox_status
after update of status on public.orders
for each row execute function public.sync_cali29_inbox_status();

notify pgrst, 'reload schema';
commit;
