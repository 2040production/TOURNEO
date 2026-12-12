begin;

create or replace function public.admin_delete_empty_tour(p_tour_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tour public.tours%rowtype;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;

  select * into v_tour
  from public.tours
  where id = p_tour_id
  for update;

  if not found then
    raise exception 'tour_not_found' using errcode = 'P0002';
  end if;
  if v_tour.status not in ('planned', 'cancelled') then
    raise exception 'tour_not_deletable' using errcode = '23514';
  end if;
  if exists (select 1 from public.orders where tour_id = p_tour_id)
    or exists (select 1 from public.cash_entries where tour_id = p_tour_id)
    or exists (select 1 from public.tour_closures where tour_id = p_tour_id) then
    raise exception 'tour_has_history' using errcode = '23514';
  end if;

  delete from public.tours where id = p_tour_id;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, old_data, new_data)
  values ((select auth.uid()), 'empty_tour_deleted', 'tour', p_tour_id::text,
    to_jsonb(v_tour), jsonb_build_object('deleted', true));
end;
$$;

revoke all on function public.admin_delete_empty_tour(uuid) from public, anon;
grant execute on function public.admin_delete_empty_tour(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
