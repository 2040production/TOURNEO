begin;

create table if not exists public.driver_payroll_settings (
  driver_id uuid primary key references public.profiles(id) on delete cascade,
  salary_per_period_cents bigint not null default 200000 check (salary_per_period_cents > 0),
  anchor_date date not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.driver_payroll_entries (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.profiles(id) on delete cascade,
  entry_type text not null check (entry_type in ('salary','bonus','payment')),
  amount_cents bigint not null check (amount_cents > 0),
  period_start date,
  period_end date,
  note text not null default '',
  idempotency_key text unique,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check ((period_start is null and period_end is null) or
    (period_start is not null and period_end is not null and period_end >= period_start))
);
create index if not exists driver_payroll_entries_driver_date_idx on public.driver_payroll_entries(driver_id,created_at desc);
create index if not exists driver_payroll_entries_driver_period_idx on public.driver_payroll_entries(driver_id,period_start);
alter table public.driver_payroll_settings enable row level security;
alter table public.driver_payroll_entries enable row level security;
revoke all on public.driver_payroll_settings,public.driver_payroll_entries from public,anon;
grant select on public.driver_payroll_settings,public.driver_payroll_entries to authenticated;
drop policy if exists driver_payroll_settings_read_self_admin on public.driver_payroll_settings;
create policy driver_payroll_settings_read_self_admin on public.driver_payroll_settings for select to authenticated
  using (driver_id=(select auth.uid()) or (select public.is_admin()));
drop policy if exists driver_payroll_entries_read_self_admin on public.driver_payroll_entries;
create policy driver_payroll_entries_read_self_admin on public.driver_payroll_entries for select to authenticated
  using (driver_id=(select auth.uid()) or (select public.is_admin()));

create or replace function public.initialize_driver_payroll_settings()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role='driver' then
    insert into public.driver_payroll_settings(driver_id,salary_per_period_cents,anchor_date)
    values(new.id,200000,coalesce(new.created_at::date,current_date)) on conflict(driver_id) do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists profiles_initialize_driver_payroll on public.profiles;
create trigger profiles_initialize_driver_payroll after insert on public.profiles
for each row execute function public.initialize_driver_payroll_settings();
do $$
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    alter publication supabase_realtime add table public.driver_payroll_entries;
  end if;
exception when duplicate_object then null;
end;
$$;

create or replace function public.ensure_driver_payroll_periods(p_driver_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_start date; v_end date; v_amount bigint;
begin
  select anchor_date,salary_per_period_cents into v_start,v_amount
  from public.driver_payroll_settings where driver_id=p_driver_id;
  if not found then return; end if;
  while v_start<=current_date loop
    v_end:=(v_start + interval '1 month')::date;
    insert into public.driver_payroll_entries(driver_id,entry_type,amount_cents,period_start,period_end,note,idempotency_key)
    values(p_driver_id,'salary',v_amount,v_start,v_end,
      'Salaire période du '||to_char(v_start,'DD/MM/YYYY')||' au '||to_char(v_end,'DD/MM/YYYY'),
      'salary:'||p_driver_id::text||':'||v_start::text)
    on conflict(idempotency_key) do nothing;
    v_start:=v_end+1;
  end loop;
end;
$$;
revoke all on function public.ensure_driver_payroll_periods(uuid) from public,anon,authenticated;

create or replace function public.driver_payroll_snapshot(p_driver_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_result jsonb;
begin
  perform public.ensure_driver_payroll_periods(p_driver_id);
  select jsonb_build_object(
    'configured',s.driver_id is not null,'salary_per_period_cents',s.salary_per_period_cents,'anchor_date',s.anchor_date,
    'current_period_start',cur.period_start,'current_period_end',cur.period_end,
    'current_period_due_cents',coalesce(cur.period_due,0),'total_due_cents',coalesce(total.due,0),
    'entries',coalesce(hist.entries,'[]'::jsonb))
  into v_result
  from (select p_driver_id as id) d
  left join public.driver_payroll_settings s on s.driver_id=d.id
  left join lateral (
    select e.period_start,e.period_end,
      (select coalesce(sum(case when x.entry_type='payment' then -x.amount_cents else x.amount_cents end),0)
       from public.driver_payroll_entries x where x.driver_id=d.id and x.period_start=e.period_start) as period_due
    from public.driver_payroll_entries e where e.driver_id=d.id and e.entry_type='salary'
      and e.period_start<=current_date and e.period_end>=current_date
    order by e.period_start desc limit 1
  ) cur on true
  left join lateral (
    select coalesce(sum(case when e.entry_type='payment' then -e.amount_cents else e.amount_cents end),0) as due
    from public.driver_payroll_entries e where e.driver_id=d.id
  ) total on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',e.id,'entry_type',e.entry_type,'amount_cents',e.amount_cents,
      'period_start',e.period_start,'period_end',e.period_end,'note',e.note,'created_at',e.created_at)
      order by e.created_at desc) as entries
    from (select * from public.driver_payroll_entries x where x.driver_id=d.id order by x.created_at desc limit 150) e
  ) hist on true;
  return v_result;
end;
$$;
revoke all on function public.driver_payroll_snapshot(uuid) from public,anon,authenticated;

create or replace function public.driver_get_my_payroll()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or not (select public.is_active_user()) or
    not exists(select 1 from public.profiles where id=(select auth.uid()) and role='driver') then
    raise exception 'driver_required' using errcode='42501';
  end if;
  return public.driver_payroll_snapshot((select auth.uid()));
end;
$$;
revoke all on function public.driver_get_my_payroll() from public,anon;
grant execute on function public.driver_get_my_payroll() to authenticated;

create or replace function public.admin_get_driver_payroll(p_driver_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if not exists(select 1 from public.profiles where id=p_driver_id and role='driver') then
    raise exception 'driver_not_found' using errcode='22023';
  end if;
  return public.driver_payroll_snapshot(p_driver_id);
end;
$$;
revoke all on function public.admin_get_driver_payroll(uuid) from public,anon;
grant execute on function public.admin_get_driver_payroll(uuid) to authenticated;

create or replace function public.admin_set_driver_payroll(p_driver_id uuid,p_salary_per_period numeric,p_anchor_date date)
returns void language plpgsql security definer set search_path = '' as $$
declare v_salary bigint;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_salary_per_period is null or p_salary_per_period<=0 or p_anchor_date is null then raise exception 'invalid_payroll_settings' using errcode='22023'; end if;
  v_salary:=round(p_salary_per_period*100)::bigint;
  if not exists(select 1 from public.profiles where id=p_driver_id and role='driver') then raise exception 'driver_not_found' using errcode='22023'; end if;
  insert into public.driver_payroll_settings(driver_id,salary_per_period_cents,anchor_date)
  values(p_driver_id,v_salary,p_anchor_date)
  on conflict(driver_id) do update set salary_per_period_cents=excluded.salary_per_period_cents,anchor_date=excluded.anchor_date,updated_at=now();
  perform public.ensure_driver_payroll_periods(p_driver_id);
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
  values((select auth.uid()),'driver_payroll_settings_updated','driver_payroll',p_driver_id::text,
    jsonb_build_object('salary_per_period_cents',v_salary,'anchor_date',p_anchor_date));
end;
$$;
revoke all on function public.admin_set_driver_payroll(uuid,numeric,date) from public,anon;
grant execute on function public.admin_set_driver_payroll(uuid,numeric,date) to authenticated;

create or replace function public.admin_record_driver_payroll_movement(p_driver_id uuid,p_entry_type text,p_amount numeric,p_note text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare v_amount bigint; v_cash bigint; v_due bigint; v_start date; v_end date; v_entry uuid;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_entry_type is null or p_entry_type not in ('bonus','payment') then raise exception 'invalid_payroll_entry_type' using errcode='22023'; end if;
  if p_amount is null or p_amount<=0 then raise exception 'positive_amount_required' using errcode='22023'; end if;
  v_amount:=round(p_amount*100)::bigint;
  perform 1 from public.profiles where id=p_driver_id and role='driver' for update;
  if not found then raise exception 'driver_not_found' using errcode='22023'; end if;
  if not exists(select 1 from public.driver_payroll_settings where driver_id=p_driver_id) then
    raise exception 'payroll_not_configured' using errcode='23514';
  end if;
  perform public.ensure_driver_payroll_periods(p_driver_id);
  select period_start,period_end into v_start,v_end from public.driver_payroll_entries
    where driver_id=p_driver_id and entry_type='salary' and period_start<=current_date and period_end>=current_date
    order by period_start desc limit 1;
  if p_entry_type='payment' then
    select coalesce(sum(case when entry_type='payment' then -amount_cents else amount_cents end),0)
      into v_due from public.driver_payroll_entries where driver_id=p_driver_id;
    if v_amount>v_due then raise exception 'payment_exceeds_payroll_due' using errcode='23514'; end if;
    select coalesce(sum(case when entry_type in ('collection','adjustment') then amount else -abs(amount) end),0)
      into v_cash from public.cash_entries where driver_id=p_driver_id;
    if v_amount>v_cash then raise exception 'insufficient_driver_cash' using errcode='23514'; end if;
  end if;
  insert into public.driver_payroll_entries(driver_id,entry_type,amount_cents,period_start,period_end,note,created_by)
  values(p_driver_id,p_entry_type,v_amount,v_start,v_end,
    coalesce(nullif(btrim(p_note),''),case when p_entry_type='bonus' then 'Prime ajoutée à la rémunération due' else 'Paiement de rémunération' end),
    (select auth.uid())) returning id into v_entry;
  if p_entry_type='payment' then
    insert into public.cash_entries(driver_id,entry_type,amount,note,created_by)
    values(p_driver_id,'payout',v_amount,'Paiement de rémunération : '||coalesce(nullif(btrim(p_note),''),'paiement enregistré'),(select auth.uid()));
  end if;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
  values((select auth.uid()),case when p_entry_type='bonus' then 'driver_payroll_bonus_added' else 'driver_payroll_payment_recorded' end,
    'driver_payroll_entry',v_entry::text,jsonb_build_object('driver_id',p_driver_id,'entry_type',p_entry_type,'amount_cents',v_amount));
end;
$$;
revoke all on function public.admin_record_driver_payroll_movement(uuid,text,numeric,text) from public,anon;
grant execute on function public.admin_record_driver_payroll_movement(uuid,text,numeric,text) to authenticated;

-- Opening state supplied for green. The history record does not debit cash again.
insert into public.driver_payroll_settings(driver_id,salary_per_period_cents,anchor_date)
select id,200000,date '2026-11-22' from public.profiles where role='driver' and lower(username)='green'
on conflict(driver_id) do update set salary_per_period_cents=excluded.salary_per_period_cents,anchor_date=excluded.anchor_date,updated_at=now();
insert into public.driver_payroll_entries(driver_id,entry_type,amount_cents,period_start,period_end,note,idempotency_key)
select id,'salary',200000,date '2026-11-22',date '2026-12-22','Salaire période du 22/11/2026 au 22/12/2026',
  'salary:'||id::text||':2026-11-22' from public.profiles where role='driver' and lower(username)='green'
on conflict(idempotency_key) do nothing;
insert into public.driver_payroll_entries(driver_id,entry_type,amount_cents,period_start,period_end,note,idempotency_key)
select id,'payment',104000,date '2026-11-22',date '2026-12-22','Déjà versé avant la mise en place du suivi','green-opening-payment-20261122'
from public.profiles where role='driver' and lower(username)='green' on conflict(idempotency_key) do nothing;

commit;
