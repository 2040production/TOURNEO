begin;

do $$
declare
  v_driver uuid := '41da673d-b6c8-4baa-91d7-7ce8272ce5bb';
  v_bonus public.driver_payroll_entries%rowtype;
  v_cash bigint;
  v_cash_entry_id uuid;
  v_cash_key text;
begin
  select * into v_bonus
  from public.driver_payroll_entries e
  where e.driver_id=v_driver and e.entry_type='bonus'
    and e.amount_cents=2000 and e.note='Prime trajet le Drennec'
  order by e.created_at desc limit 1 for update;
  if not found then raise exception 'green_bonus_not_found'; end if;

  v_cash_key := 'cash:bonus:'||v_driver::text||':'||split_part(v_bonus.idempotency_key,':',4);
  if v_bonus.bonus_source='cash' and v_bonus.cash_entry_id is not null then
    return;
  end if;
  if v_bonus.bonus_source is not null or v_bonus.cash_entry_id is not null then
    raise exception 'green_bonus_already_corrected_differently';
  end if;
  if exists(select 1 from public.tours t where t.driver_id=v_driver and t.status in ('planned','in_progress','submitted')) then
    raise exception 'green_has_open_tour';
  end if;
  select public._driver_cash_balance_cents(v_driver) into v_cash;
  if v_cash<2000 then raise exception 'green_cash_insufficient'; end if;

  insert into public.cash_entries(driver_id,entry_type,amount,note,idempotency_key)
  values(v_driver,'payout',2000,
    'Prime exceptionnelle de 20,00 € débitée de la caisse (correction du 16/12/2026)',v_cash_key)
  on conflict do nothing
  returning id into v_cash_entry_id;
  if v_cash_entry_id is null then
    select c.id into v_cash_entry_id from public.cash_entries c where c.idempotency_key=v_cash_key;
  end if;
  if v_cash_entry_id is null then raise exception 'green_bonus_cash_entry_failed'; end if;

  update public.driver_payroll_entries
  set bonus_source='cash',cash_entry_id=v_cash_entry_id
  where id=v_bonus.id;
end;
$$;

commit;
