begin;

-- Paie et clôture de tournée restent séparées : aucune paie ne peut être
-- enregistrée tant qu'une tournée du livreur n'est pas clôturée.
create or replace function public._guard_payroll_payment_after_tour_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_open_tour_id uuid;
begin
  if new.entry_type <> 'payment' then
    return new;
  end if;

  select t.id into v_open_tour_id
  from public.tours t
  where t.driver_id = new.driver_id
    and t.status in ('planned', 'in_progress', 'submitted')
  order by t.created_at desc
  limit 1
  for update;

  if v_open_tour_id is not null then
    raise exception 'driver_has_open_tour'
      using errcode = '23514',
        detail = 'Close the driver tour and record its cash remittance before recording payroll payment.';
  end if;

  return new;
end;
$$;

revoke all on function public._guard_payroll_payment_after_tour_close() from public, anon, authenticated;

drop trigger if exists driver_payroll_payment_requires_closed_tour on public.driver_payroll_entries;
create trigger driver_payroll_payment_requires_closed_tour
before insert on public.driver_payroll_entries
for each row execute function public._guard_payroll_payment_after_tour_close();

notify pgrst, 'reload schema';
commit;
