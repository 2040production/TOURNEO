-- Admin controls for safe, audited tour status changes from the dispatch panel.
begin;

create or replace function public.admin_set_tour_status(p_tour_id uuid,p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tour public.tours%rowtype;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if p_status not in ('in_progress','cancelled') then
    raise exception 'invalid_tour_status' using errcode='22023';
  end if;

  select * into v_tour from public.tours where id=p_tour_id for update;
  if not found then raise exception 'tour_not_found' using errcode='P0002'; end if;

  if p_status='in_progress' and v_tour.status='planned' then
    update public.tours set status='in_progress',started_at=coalesce(started_at,now()),updated_at=now() where id=p_tour_id;
  elsif p_status='cancelled' and v_tour.status in ('planned','in_progress') then
    if exists (select 1 from public.orders where tour_id=p_tour_id and status in ('assigned','in_delivery')) then
      raise exception 'tour_has_active_orders' using errcode='23514';
    end if;
    update public.tours set status='cancelled',closed_at=now(),updated_at=now() where id=p_tour_id;
  else
    raise exception 'invalid_tour_status_transition' using errcode='23514';
  end if;

  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
  values((select auth.uid()),'tour_status_changed','tour',p_tour_id::text,to_jsonb(v_tour),
    jsonb_build_object('status',p_status,'previous_status',v_tour.status));
end;
$$;
revoke all on function public.admin_set_tour_status(uuid,text) from public,anon;
grant execute on function public.admin_set_tour_status(uuid,text) to authenticated;

notify pgrst,'reload schema';
commit;
