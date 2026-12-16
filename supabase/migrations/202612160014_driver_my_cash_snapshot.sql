begin;
create function public.driver_get_my_cash_snapshot()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_id uuid := (select auth.uid());
begin
 if v_id is null or not exists(select 1 from public.profiles p where p.id=v_id and p.role='driver' and p.active) then
  raise exception 'active_driver_required' using errcode='42501';
 end if;
 return jsonb_build_object('balance_cents',public._driver_cash_balance_cents(v_id));
end $$;
revoke all on function public.driver_get_my_cash_snapshot() from public,anon;
grant execute on function public.driver_get_my_cash_snapshot() to authenticated;
notify pgrst,'reload schema';
commit;
