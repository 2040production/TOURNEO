begin;
alter table public.cali29_confirmed_orders add column edit_version integer not null default 0,add column edit_ticket uuid;
create table public.received_edits(
 ticket uuid primary key, source_id uuid not null, actor uuid not null, before_data jsonb not null, patch jsonb not null,
 created_at timestamptz not null default now(), result jsonb);
alter table public.received_edits enable row level security;
revoke all on public.received_edits from public,anon,authenticated;
create function public.lock_edit_pending() returns trigger language plpgsql set search_path='' as $$
begin
 if old.edit_ticket is not null then
  if tg_op='DELETE' then raise exception 'edit_in_progress';end if;
  if new.edit_ticket is not null then raise exception 'edit_in_progress';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
create trigger received_edit_guard before update or delete on public.cali29_confirmed_orders for each row execute function public.lock_edit_pending();
create function public.stage_received_edit(p_id uuid,p_actor uuid,p_version int,p_patch jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.cali29_confirmed_orders; k uuid; x jsonb;
begin
 if not exists(select from public.profiles where id=p_actor and active and role='admin') then raise exception 'admin_required';end if;
 select * into o from public.cali29_confirmed_orders where id=p_id for update;
 if not found or o.workflow_status<>'pending' or o.archived_at is not null or o.operational_order_id is not null or o.linked_tourneo_order_id is not null or o.cali29_order_id is null or o.edit_version is distinct from p_version then raise exception 'order_changed';end if;
 if o.edit_ticket is not null then
  if p_patch is not null and p_patch is distinct from (select patch from public.received_edits where ticket=o.edit_ticket) then raise exception 'edit_in_progress';end if;
  k:=o.edit_ticket;
 else
  if p_patch is null or length(p_patch::text)>50000 or coalesce(length(trim(p_patch->>'reason')),0) not between 1 and 200 then raise exception 'invalid_edit';end if;
  for x in select value from jsonb_array_elements(p_patch->'items') loop
   if public.cali29_product_id(x->>'name') is null then raise exception 'unknown_product';end if;
  end loop;
  k:=gen_random_uuid();
  insert into public.received_edits(ticket,source_id,actor,before_data,patch) values(k,p_id,p_actor,jsonb_build_object('items',o.items,'delivery',o.delivery,'totals',o.totals,'total',o.total),p_patch);
  update public.cali29_confirmed_orders set edit_ticket=k where id=p_id;
 end if;
 return jsonb_build_object('ticket',k,'order',o.cali29_order_id,'reference',o.external_reference,'previous',o.total,'patch',(select patch from public.received_edits where ticket=k));
end $$;
create function public.finish_received_edit(p_ticket uuid,p_result jsonb) returns void language plpgsql security definer set search_path='' as $$
begin
 if p_result->>'status'='ok' then
  update public.cali29_confirmed_orders set items=p_result->'items',delivery=p_result->'delivery',totals=p_result->'totals',total=(p_result->'totals'->>'total')::numeric,edit_ticket=null,edit_version=edit_version+1 where edit_ticket=p_ticket and workflow_status='pending';
 elsif p_result->>'status'='rejected' then
  update public.cali29_confirmed_orders set edit_ticket=null where edit_ticket=p_ticket;
 else raise exception 'invalid_response';end if;
 update public.received_edits set result=p_result where ticket=p_ticket and result is null;
end $$;
revoke all on function public.lock_edit_pending(),public.stage_received_edit(uuid,uuid,int,jsonb),public.finish_received_edit(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.stage_received_edit(uuid,uuid,int,jsonb),public.finish_received_edit(uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
