begin;

-- This migration extends the existing TOURNEO cash and payroll ledgers.
-- It never deletes or rewrites existing financial entries.
do $$
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.cash_entries') is null
     or to_regclass('public.tours') is null
     or to_regclass('public.tour_closures') is null
     or to_regclass('public.audit_log') is null
     or to_regclass('public.driver_payroll_settings') is null
     or to_regclass('public.driver_payroll_entries') is null then
    raise exception 'SCHEMA_INCOMPATIBLE: tables financières TOURNEO manquantes';
  end if;
end;
$$;

alter table public.cash_entries
  add column if not exists idempotency_key text;

create unique index if not exists cash_entries_idempotency_uidx
  on public.cash_entries(idempotency_key)
  where idempotency_key is not null;

alter table public.cash_entries
  drop constraint if exists cash_entries_entry_type_check,
  drop constraint if exists cash_entries_amount_check,
  drop constraint if exists cash_entries_check;

alter table public.cash_entries
  add constraint cash_entries_entry_type_check
    check (entry_type in ('collection','remittance','expense','adjustment','refund','payout','opening_balance')),
  add constraint cash_entries_amount_check
    check (
      (entry_type in ('collection','refund') and amount >= 0)
      or (entry_type = 'opening_balance' and amount >= 0)
      or (entry_type in ('remittance','expense','adjustment','payout') and amount <> 0)
    );

create unique index if not exists cash_entries_one_opening_balance_per_driver_uidx
  on public.cash_entries(driver_id)
  where entry_type = 'opening_balance';

alter table public.driver_payroll_entries
  add column if not exists payment_source text,
  add column if not exists cash_entry_id uuid references public.cash_entries(id) on delete set null;

-- Old payroll rows remain explicitly historical: no old cash movement is recreated.
update public.driver_payroll_entries
set payment_source = 'historical'
where entry_type = 'payment' and payment_source is null;

alter table public.driver_payroll_entries
  drop constraint if exists driver_payroll_payment_source_check,
  add constraint driver_payroll_payment_source_check
    check (
      (entry_type = 'payment' and payment_source in ('cash','external','historical'))
      or (entry_type <> 'payment' and payment_source is null)
    );

-- One shared balance calculation is used by reads and every cash-debiting RPC.
create or replace function public._driver_cash_balance_cents(p_driver_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(
    case
      when c.entry_type in ('collection','adjustment','opening_balance') then c.amount
      else -abs(c.amount)
    end
  ),0)::bigint
  from public.cash_entries c
  where c.driver_id = p_driver_id;
$$;
revoke all on function public._driver_cash_balance_cents(uuid) from public, anon, authenticated;

create or replace function public.admin_get_driver_cash_snapshot(p_driver_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id=p_driver_id and p.role='driver') then
    raise exception 'driver_not_found' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'balance_cents', public._driver_cash_balance_cents(p_driver_id),
    'opening_balance_set', exists (
      select 1 from public.cash_entries c
      where c.driver_id=p_driver_id and c.entry_type='opening_balance'
    ),
    'opening_balance_available', not exists (
      select 1 from public.cash_entries c where c.driver_id=p_driver_id
    )
  );
end;
$$;
revoke all on function public.admin_get_driver_cash_snapshot(uuid) from public, anon;
grant execute on function public.admin_get_driver_cash_snapshot(uuid) to authenticated;

create or replace function public.admin_set_driver_initial_cash(
  p_driver_id uuid,
  p_amount numeric,
  p_note text default '',
  p_action_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_amount_cents bigint;
  v_key text;
  v_entry_id uuid;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'valid_initial_cash_required' using errcode='22023';
  end if;
  v_amount_cents := round(p_amount*100)::bigint;
  if v_amount_cents < 0 then
    raise exception 'valid_initial_cash_required' using errcode='22023';
  end if;

  perform 1 from public.profiles p where p.id=p_driver_id and p.role='driver' for update;
  if not found then raise exception 'driver_not_found' using errcode='22023'; end if;

  v_key := 'cash-opening:' || p_driver_id::text;
  if exists(select 1 from public.cash_entries c where c.driver_id=p_driver_id and c.entry_type='opening_balance') then
    raise exception 'initial_cash_already_set' using errcode='23505';
  end if;
  if exists(select 1 from public.cash_entries c where c.driver_id=p_driver_id) then
    raise exception 'cash_opening_requires_empty_ledger' using errcode='23514';
  end if;

  insert into public.cash_entries(driver_id,entry_type,amount,note,created_by,idempotency_key)
  values(
    p_driver_id,'opening_balance',v_amount_cents,
    coalesce(nullif(btrim(p_note),''),'Solde initial de caisse'),
    (select auth.uid()),v_key
  ) returning id into v_entry_id;

  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
  values((select auth.uid()),'driver_cash_initial_balance_set','cash_entry',v_entry_id::text,
    jsonb_build_object('driver_id',p_driver_id,'amount_cents',v_amount_cents,'action_id',p_action_id));
end;
$$;
revoke all on function public.admin_set_driver_initial_cash(uuid,numeric,text,uuid) from public, anon;
grant execute on function public.admin_set_driver_initial_cash(uuid,numeric,text,uuid) to authenticated;

create or replace function public.admin_adjust_driver_cash(
  p_driver_id uuid,
  p_amount numeric,
  p_note text,
  p_action_id uuid
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_amount_cents bigint;
  v_before bigint;
  v_after bigint;
  v_key text;
  v_entry_id uuid;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_amount is null or p_amount=0 or p_action_id is null or nullif(btrim(coalesce(p_note,'')),'') is null then
    raise exception 'valid_adjustment_required' using errcode='22023';
  end if;
  v_amount_cents := round(p_amount*100)::bigint;
  if v_amount_cents=0 then raise exception 'valid_adjustment_required' using errcode='22023'; end if;

  perform 1 from public.profiles p where p.id=p_driver_id and p.role='driver' for update;
  if not found then raise exception 'driver_not_found' using errcode='22023'; end if;
  v_key := 'cash-adjustment:'||p_driver_id::text||':'||p_action_id::text;
  if exists(select 1 from public.cash_entries c where c.idempotency_key=v_key) then
    return public._driver_cash_balance_cents(p_driver_id);
  end if;

  v_before := public._driver_cash_balance_cents(p_driver_id);
  v_after := v_before + v_amount_cents;
  if v_after < 0 then raise exception 'insufficient_driver_cash' using errcode='23514'; end if;

  insert into public.cash_entries(driver_id,entry_type,amount,note,created_by,idempotency_key)
  values(p_driver_id,'adjustment',v_amount_cents,btrim(p_note),(select auth.uid()),v_key)
  returning id into v_entry_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
  values((select auth.uid()),'driver_cash_adjusted','cash_entry',v_entry_id::text,
    jsonb_build_object('balance_before_cents',v_before),
    jsonb_build_object('driver_id',p_driver_id,'amount_cents',v_amount_cents,'balance_after_cents',v_after,'note',btrim(p_note)));
  return v_after;
end;
$$;
revoke all on function public.admin_adjust_driver_cash(uuid,numeric,text,uuid) from public, anon;
grant execute on function public.admin_adjust_driver_cash(uuid,numeric,text,uuid) to authenticated;

-- Serialize every cash entry with payments, remittances, and balance corrections.
create or replace function public.lock_cash_entry_driver()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.profiles p where p.id=new.driver_id for update;
  if not found then raise exception 'driver_not_found' using errcode='22023'; end if;
  return new;
end;
$$;
revoke all on function public.lock_cash_entry_driver() from public, anon, authenticated;

drop trigger if exists cash_entries_set_driver_from_tour on public.cash_entries;
drop trigger if exists cash_entries_10_set_driver_from_tour on public.cash_entries;
drop trigger if exists cash_entries_20_lock_driver on public.cash_entries;
create trigger cash_entries_10_set_driver_from_tour
before insert or update of tour_id on public.cash_entries
for each row execute function public.set_cash_entry_driver_from_tour();
create trigger cash_entries_20_lock_driver
before insert on public.cash_entries
for each row execute function public.lock_cash_entry_driver();

-- Keep the existing remittance API transactional and make browser retries idempotent.
drop function if exists public.admin_record_driver_cash_movement(uuid,text,numeric,text);
create or replace function public.admin_record_driver_cash_movement(
  p_driver_id uuid,
  p_entry_type text,
  p_amount numeric,
  p_note text,
  p_action_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_amount_cents bigint;
  v_balance_cents bigint;
  v_entry_id uuid;
  v_key text;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_entry_type is null or p_entry_type not in ('remittance','payout') then
    raise exception 'invalid_cash_entry_type' using errcode='22023';
  end if;
  if p_amount is null or p_amount<=0 or p_action_id is null then
    raise exception 'positive_amount_and_action_required' using errcode='22023';
  end if;
  v_amount_cents := round(p_amount*100)::bigint;
  if v_amount_cents<=0 then raise exception 'positive_amount_required' using errcode='22023'; end if;
  perform 1 from public.profiles p where p.id=p_driver_id and p.role='driver' for update;
  if not found then raise exception 'driver_not_found' using errcode='22023'; end if;

  v_key := 'cash-movement:'||p_driver_id::text||':'||p_action_id::text;
  if exists(select 1 from public.cash_entries c where c.idempotency_key=v_key) then return; end if;
  v_balance_cents := public._driver_cash_balance_cents(p_driver_id);
  if v_balance_cents < v_amount_cents then raise exception 'insufficient_driver_cash' using errcode='23514'; end if;

  insert into public.cash_entries(driver_id,entry_type,amount,note,created_by,idempotency_key)
  values(p_driver_id,p_entry_type,v_amount_cents,
    coalesce(nullif(btrim(p_note),''),case when p_entry_type='remittance' then 'Remise reçue' else 'Sortie de caisse' end),
    (select auth.uid()),v_key)
  returning id into v_entry_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
  values((select auth.uid()),case when p_entry_type='remittance' then 'driver_cash_remittance_recorded' else 'driver_cash_payout_recorded' end,
    'cash_entry',v_entry_id::text,jsonb_build_object('driver_id',p_driver_id,'entry_type',p_entry_type,
      'amount_cents',v_amount_cents,'balance_before_cents',v_balance_cents));
end;
$$;
revoke all on function public.admin_record_driver_cash_movement(uuid,text,numeric,text,uuid) from public, anon;
grant execute on function public.admin_record_driver_cash_movement(uuid,text,numeric,text,uuid) to authenticated;

-- Create a monthly salary row once per cycle; later salary changes affect only rows not yet accrued.
create or replace function public.ensure_driver_payroll_periods(p_driver_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start date;
  v_end date;
  v_amount bigint;
  v_today date := (now() at time zone 'Europe/Paris')::date;
begin
  perform 1 from public.profiles p where p.id=p_driver_id for update;
  if not found then return; end if;
  select s.anchor_date,s.salary_per_period_cents into v_start,v_amount
  from public.driver_payroll_settings s where s.driver_id=p_driver_id;
  if not found then return; end if;

  while v_start <= v_today loop
    v_end := (v_start + interval '1 month')::date;
    insert into public.driver_payroll_entries(driver_id,entry_type,amount_cents,period_start,period_end,note,idempotency_key)
    values(p_driver_id,'salary',v_amount,v_start,v_end,
      'Salaire mensuel période du '||to_char(v_start,'DD/MM/YYYY')||' au '||to_char(v_end,'DD/MM/YYYY'),
      'salary:'||p_driver_id::text||':'||v_start::text)
    on conflict(idempotency_key) do nothing;
    v_start := v_end+1;
  end loop;
end;
$$;
revoke all on function public.ensure_driver_payroll_periods(uuid) from public, anon, authenticated;

create or replace function public.driver_payroll_snapshot(p_driver_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_config public.driver_payroll_settings%rowtype;
  v_today date := (now() at time zone 'Europe/Paris')::date;
  v_start date;
  v_end date;
  v_anchor_locked boolean;
  v_total_due bigint;
  v_total_paid bigint;
  v_period_due bigint;
  v_period_paid bigint;
  v_entries jsonb;
begin
  perform public.ensure_driver_payroll_periods(p_driver_id);
  select * into v_config from public.driver_payroll_settings s where s.driver_id=p_driver_id;
  if not found then
    return jsonb_build_object('configured',false,'salary_monthly_cents',null,'salary_per_period_cents',null,
      'anchor_date',null,'anchor_locked',false,'current_period_start',null,'current_period_end',null,
      'current_period_due_cents',0,'current_period_paid_cents',0,'total_due_cents',0,'total_paid_cents',0,'entries','[]'::jsonb);
  end if;

  select e.period_start,e.period_end into v_start,v_end
  from public.driver_payroll_entries e
  where e.driver_id=p_driver_id and e.entry_type='salary'
    and e.period_start<=v_today and e.period_end>=v_today
  order by e.period_start desc limit 1;

  select coalesce(sum(case when e.entry_type='payment' then -e.amount_cents else e.amount_cents end),0)::bigint,
         coalesce(sum(case when e.entry_type='payment' then e.amount_cents else 0 end),0)::bigint
  into v_total_due,v_total_paid
  from public.driver_payroll_entries e where e.driver_id=p_driver_id;

  if v_start is not null then
    select coalesce(sum(case when e.entry_type='payment' then -e.amount_cents else e.amount_cents end),0)::bigint,
           coalesce(sum(case when e.entry_type='payment' then e.amount_cents else 0 end),0)::bigint
    into v_period_due,v_period_paid
    from public.driver_payroll_entries e
    where e.driver_id=p_driver_id and e.period_start=v_start and e.period_end=v_end;
  else
    v_period_due:=0;
    v_period_paid:=0;
  end if;

  select exists(select 1 from public.driver_payroll_entries e where e.driver_id=p_driver_id and e.entry_type='salary')
    into v_anchor_locked;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id',e.id,'entry_type',e.entry_type,'amount_cents',e.amount_cents,
      'period_start',e.period_start,'period_end',e.period_end,'note',e.note,
      'payment_source',e.payment_source,'created_at',e.created_at
    ) order by e.created_at desc,e.id desc),'[]'::jsonb)
    into v_entries
    from public.driver_payroll_entries e where e.driver_id=p_driver_id;

  return jsonb_build_object(
    'configured',true,
    'salary_monthly_cents',v_config.salary_per_period_cents,
    'salary_per_period_cents',v_config.salary_per_period_cents,
    'anchor_date',v_config.anchor_date,
    'anchor_locked',v_anchor_locked,
    'current_period_start',v_start,
    'current_period_end',v_end,
    'current_period_due_cents',greatest(coalesce(v_period_due,0),0),
    'current_period_paid_cents',coalesce(v_period_paid,0),
    'total_due_cents',greatest(coalesce(v_total_due,0),0),
    'total_paid_cents',coalesce(v_total_paid,0),
    'integrity_warning',case when coalesce(v_total_due,0)<0 then 'payroll_history_overpaid' else null end,
    'entries',v_entries
  );
end;
$$;
revoke all on function public.driver_payroll_snapshot(uuid) from public, anon, authenticated;

create or replace function public.driver_get_my_payroll()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not (select public.is_active_user())
     or not exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='driver') then
    raise exception 'driver_required' using errcode='42501';
  end if;
  return public.driver_payroll_snapshot((select auth.uid()));
end;
$$;
revoke all on function public.driver_get_my_payroll() from public, anon;
grant execute on function public.driver_get_my_payroll() to authenticated;

create or replace function public.admin_get_driver_payroll(p_driver_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if not exists(select 1 from public.profiles p where p.id=p_driver_id and p.role='driver') then
    raise exception 'driver_not_found' using errcode='22023';
  end if;
  return public.driver_payroll_snapshot(p_driver_id);
end;
$$;
revoke all on function public.admin_get_driver_payroll(uuid) from public, anon;
grant execute on function public.admin_get_driver_payroll(uuid) to authenticated;

create or replace function public.admin_set_driver_payroll(
  p_driver_id uuid,
  p_salary_per_period numeric,
  p_anchor_date date
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salary bigint;
  v_old public.driver_payroll_settings%rowtype;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_salary_per_period is null or p_salary_per_period<=0 or p_anchor_date is null then
    raise exception 'invalid_payroll_settings' using errcode='22023';
  end if;
  v_salary := round(p_salary_per_period*100)::bigint;
  if v_salary<=0 then raise exception 'invalid_payroll_settings' using errcode='22023'; end if;

  perform 1 from public.profiles p where p.id=p_driver_id and p.role='driver' for update;
  if not found then raise exception 'driver_not_found' using errcode='22023'; end if;
  select * into v_old from public.driver_payroll_settings s where s.driver_id=p_driver_id for update;
  if found and v_old.anchor_date is distinct from p_anchor_date
     and exists(select 1 from public.driver_payroll_entries e where e.driver_id=p_driver_id and e.entry_type='salary') then
    raise exception 'payroll_anchor_locked' using errcode='23514';
  end if;

  insert into public.driver_payroll_settings(driver_id,salary_per_period_cents,anchor_date)
  values(p_driver_id,v_salary,p_anchor_date)
  on conflict(driver_id) do update set salary_per_period_cents=excluded.salary_per_period_cents,anchor_date=excluded.anchor_date,updated_at=now();
  perform public.ensure_driver_payroll_periods(p_driver_id);
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
  values((select auth.uid()),'driver_payroll_settings_updated','driver_payroll',p_driver_id::text,
    case when v_old.driver_id is null then null else to_jsonb(v_old) end,
    jsonb_build_object('salary_per_period_cents',v_salary,'anchor_date',p_anchor_date));
end;
$$;
revoke all on function public.admin_set_driver_payroll(uuid,numeric,date) from public, anon;
grant execute on function public.admin_set_driver_payroll(uuid,numeric,date) to authenticated;

drop function if exists public.admin_record_driver_payroll_movement(uuid,text,numeric,text);
create or replace function public.admin_record_driver_payroll_movement(
  p_driver_id uuid,
  p_entry_type text,
  p_amount numeric,
  p_note text,
  p_paid_from_cash boolean,
  p_action_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_amount bigint;
  v_cash bigint;
  v_due bigint;
  v_start date;
  v_end date;
  v_entry_id uuid;
  v_cash_entry_id uuid;
  v_remaining bigint;
  v_part bigint;
  v_index integer := 0;
  v_period record;
  v_note text;
  v_key text;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_entry_type is null or p_entry_type not in ('bonus','payment') then raise exception 'invalid_payroll_entry_type' using errcode='22023'; end if;
  if p_amount is null or p_amount<=0 or p_action_id is null then raise exception 'positive_amount_and_action_required' using errcode='22023'; end if;
  if p_entry_type='payment' and p_paid_from_cash is null then raise exception 'payment_source_required' using errcode='22023'; end if;
  v_amount := round(p_amount*100)::bigint;
  if v_amount<=0 then raise exception 'positive_amount_required' using errcode='22023'; end if;

  perform 1 from public.profiles p where p.id=p_driver_id and p.role='driver' for update;
  if not found then raise exception 'driver_not_found' using errcode='22023'; end if;
  if not exists(select 1 from public.driver_payroll_settings s where s.driver_id=p_driver_id) then
    raise exception 'payroll_not_configured' using errcode='23514';
  end if;
  perform public.ensure_driver_payroll_periods(p_driver_id);

  if p_entry_type='bonus' then
    v_key := 'payroll:bonus:'||p_driver_id::text||':'||p_action_id::text;
    if exists(select 1 from public.driver_payroll_entries e where e.idempotency_key=v_key) then return; end if;
    select e.period_start,e.period_end into v_start,v_end
    from public.driver_payroll_entries e
    where e.driver_id=p_driver_id and e.entry_type='salary'
      and e.period_start<=(now() at time zone 'Europe/Paris')::date
      and e.period_end>=(now() at time zone 'Europe/Paris')::date
    order by e.period_start desc limit 1;
    insert into public.driver_payroll_entries(driver_id,entry_type,amount_cents,period_start,period_end,note,created_by,idempotency_key)
    values(p_driver_id,'bonus',v_amount,v_start,v_end,
      coalesce(nullif(btrim(p_note),''),'Prime exceptionnelle'),(select auth.uid()),v_key)
    returning id into v_entry_id;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'driver_payroll_bonus_added','driver_payroll_entry',v_entry_id::text,
      jsonb_build_object('driver_id',p_driver_id,'amount_cents',v_amount,'note',coalesce(nullif(btrim(p_note),''),'Prime exceptionnelle')));
    return;
  end if;

  v_key := 'payroll:payment:'||p_driver_id::text||':'||p_action_id::text||':%';
  if exists(select 1 from public.driver_payroll_entries e where e.driver_id=p_driver_id and e.idempotency_key like v_key) then return; end if;

  select coalesce(sum(case when e.entry_type='payment' then -e.amount_cents else e.amount_cents end),0)::bigint
    into v_due from public.driver_payroll_entries e where e.driver_id=p_driver_id;
  if v_amount>v_due then raise exception 'payment_exceeds_payroll_due' using errcode='23514'; end if;

  if p_paid_from_cash then
    v_cash := public._driver_cash_balance_cents(p_driver_id);
    if v_amount>v_cash then raise exception 'insufficient_driver_cash' using errcode='23514'; end if;
    insert into public.cash_entries(driver_id,entry_type,amount,note,created_by,idempotency_key)
    values(p_driver_id,'payout',v_amount,
      'Paiement de rémunération : '||coalesce(nullif(btrim(p_note),''),'paiement enregistré'),
      (select auth.uid()),'cash:payroll:'||p_driver_id::text||':'||p_action_id::text)
    returning id into v_cash_entry_id;
  end if;

  v_remaining := v_amount;
  v_note := coalesce(nullif(btrim(p_note),''),case when p_paid_from_cash then 'Paiement de rémunération depuis la caisse' else 'Paiement de rémunération externe' end);
  for v_period in
    select e.period_start,e.period_end,
      sum(case when e.entry_type='payment' then -e.amount_cents else e.amount_cents end)::bigint as due_cents
    from public.driver_payroll_entries e
    where e.driver_id=p_driver_id
    group by e.period_start,e.period_end
    having sum(case when e.entry_type='payment' then -e.amount_cents else e.amount_cents end)>0
    order by e.period_start nulls first,e.period_end nulls first
  loop
    exit when v_remaining<=0;
    v_part := least(v_remaining,v_period.due_cents);
    v_index := v_index+1;
    insert into public.driver_payroll_entries(
      driver_id,entry_type,amount_cents,period_start,period_end,note,created_by,
      idempotency_key,payment_source,cash_entry_id
    ) values(
      p_driver_id,'payment',v_part,v_period.period_start,v_period.period_end,v_note,(select auth.uid()),
      'payroll:payment:'||p_driver_id::text||':'||p_action_id::text||':'||v_index::text,
      case when p_paid_from_cash then 'cash' else 'external' end,v_cash_entry_id
    );
    v_remaining := v_remaining-v_part;
  end loop;
  if v_remaining<>0 then raise exception 'payroll_allocation_failed' using errcode='23514'; end if;

  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
  values((select auth.uid()),'driver_payroll_payment_recorded','driver_payroll_entry',p_action_id::text,
    jsonb_build_object('driver_id',p_driver_id,'amount_cents',v_amount,
      'payment_source',case when p_paid_from_cash then 'cash' else 'external' end,'cash_entry_id',v_cash_entry_id,'note',v_note));
end;
$$;
revoke all on function public.admin_record_driver_payroll_movement(uuid,text,numeric,text,boolean,uuid) from public, anon;
grant execute on function public.admin_record_driver_payroll_movement(uuid,text,numeric,text,boolean,uuid) to authenticated;

-- Keep the closing transaction on the same lock order as delivery processing:
-- tour, driver, then closure. This prevents a delivery/remittance deadlock.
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
  v_tour public.tours%rowtype;
  v_driver_id uuid;
  v_tour_id uuid;
  v_received_cents bigint;
  v_balance_cents bigint;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_approved is null then raise exception 'review_decision_required' using errcode='22023'; end if;
  if p_approved and (p_received_amount is null or p_received_amount<0) then
    raise exception 'valid_received_amount_required' using errcode='22023';
  end if;

  select c.driver_id,c.tour_id into v_driver_id,v_tour_id
  from public.tour_closures c where c.id=p_closure_id;
  if not found then raise exception 'closure_not_reviewable' using errcode='22023'; end if;
  select * into v_tour from public.tours t where t.id=v_tour_id for update;
  if not found then raise exception 'tour_not_found' using errcode='22023'; end if;
  perform 1 from public.profiles p where p.id=v_driver_id and p.role='driver' for update;
  if not found then raise exception 'driver_not_found' using errcode='22023'; end if;
  select * into v_closure from public.tour_closures c where c.id=p_closure_id for update;
  if not found or v_closure.status<>'submitted' or v_closure.tour_id is distinct from v_tour_id then
    raise exception 'closure_not_reviewable' using errcode='22023';
  end if;

  if p_approved then
    v_received_cents := round(p_received_amount*100)::bigint;
    v_balance_cents := public._driver_cash_balance_cents(v_driver_id);
    if v_received_cents>v_balance_cents then raise exception 'insufficient_driver_cash' using errcode='23514'; end if;
    update public.tour_closures c set status='approved',received_cash=v_received_cents,
      reviewer_note=coalesce(p_note,''),reviewed_by=(select auth.uid()),reviewed_at=now()
    where c.id=p_closure_id;
    if v_received_cents>0 then
      insert into public.cash_entries(tour_id,driver_id,entry_type,amount,note,created_by)
      values(v_tour_id,v_driver_id,'remittance',v_received_cents,
        'Remise reçue et validée par l’administrateur',(select auth.uid()));
    end if;
  else
    update public.tour_closures c set status='rejected',received_cash=null,
      reviewer_note=coalesce(p_note,''),reviewed_by=(select auth.uid()),reviewed_at=now()
    where c.id=p_closure_id;
  end if;

  update public.tours t set status=case when p_approved then 'closed' else 'in_progress' end,
    closed_at=case when p_approved then coalesce(t.closed_at,now()) else null end,updated_at=now()
  where t.id=v_tour_id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,old_data,new_data)
  values((select auth.uid()),'tour_closure_reviewed','tour_closure',p_closure_id::text,to_jsonb(v_closure),
    jsonb_build_object('approved',p_approved,'note',coalesce(p_note,''),
      'driver_declared_cash_cents',v_closure.actual_cash,
      'received_cash_cents',case when p_approved then v_received_cents else null end,
      'driver_cash_balance_before_cents',case when p_approved then v_balance_cents else null end));
end;
$$;
revoke all on function public.review_tour_closure(uuid,boolean,text,numeric) from public, anon;
grant execute on function public.review_tour_closure(uuid,boolean,text,numeric) to authenticated;

notify pgrst,'reload schema';
commit;
