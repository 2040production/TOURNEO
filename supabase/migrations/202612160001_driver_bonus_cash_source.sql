begin;

alter table public.driver_payroll_entries
  add column if not exists bonus_source text,
  add column if not exists cash_entry_id uuid references public.cash_entries(id) on delete set null;

alter table public.driver_payroll_entries
  drop constraint if exists driver_payroll_bonus_source_check,
  add constraint driver_payroll_bonus_source_check
    check ((entry_type = 'bonus' and (bonus_source in ('cash','external') or bonus_source is null))
      or (entry_type <> 'bonus' and bonus_source is null));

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

  select coalesce(sum(case when e.entry_type='payment' then -e.amount_cents when e.entry_type='salary' then e.amount_cents else 0 end),0)::bigint,
         coalesce(sum(case when e.entry_type='payment' then e.amount_cents else 0 end),0)::bigint
  into v_total_due,v_total_paid
  from public.driver_payroll_entries e where e.driver_id=p_driver_id;

  if v_start is not null then
    select coalesce(sum(case when e.entry_type='payment' then -e.amount_cents when e.entry_type='salary' then e.amount_cents else 0 end),0)::bigint,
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
      'payment_source',e.payment_source,'bonus_source',e.bonus_source,'created_at',e.created_at
    ) order by e.created_at desc,e.id desc),'[]'::jsonb)
    into v_entries
    from public.driver_payroll_entries e where e.driver_id=p_driver_id;

  return jsonb_build_object(
    'configured',true,'salary_monthly_cents',v_config.salary_per_period_cents,
    'salary_per_period_cents',v_config.salary_per_period_cents,'anchor_date',v_config.anchor_date,
    'anchor_locked',v_anchor_locked,'current_period_start',v_start,'current_period_end',v_end,
    'current_period_due_cents',greatest(coalesce(v_period_due,0),0),
    'current_period_paid_cents',coalesce(v_period_paid,0),
    'total_due_cents',greatest(coalesce(v_total_due,0),0),
    'total_paid_cents',coalesce(v_total_paid,0),
    'integrity_warning',case when coalesce(v_total_due,0)<0 then 'payroll_history_overpaid' else null end,
    'entries',v_entries
  );
end;
$$;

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
  if p_paid_from_cash is null then raise exception 'payment_source_required' using errcode='22023'; end if;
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

    if p_paid_from_cash then
      v_cash := public._driver_cash_balance_cents(p_driver_id);
      if v_amount>v_cash then raise exception 'insufficient_driver_cash' using errcode='23514'; end if;
      insert into public.cash_entries(driver_id,entry_type,amount,note,created_by,idempotency_key)
      values(p_driver_id,'payout',v_amount,
        'Prime exceptionnelle : '||coalesce(nullif(btrim(p_note),''),'prime enregistrée'),
        (select auth.uid()),'cash:bonus:'||p_driver_id::text||':'||p_action_id::text)
      returning id into v_cash_entry_id;
    end if;

    insert into public.driver_payroll_entries(
      driver_id,entry_type,amount_cents,period_start,period_end,note,created_by,idempotency_key,bonus_source,cash_entry_id
    ) values(
      p_driver_id,'bonus',v_amount,v_start,v_end,
      coalesce(nullif(btrim(p_note),''),'Prime exceptionnelle'),(select auth.uid()),v_key,
      case when p_paid_from_cash then 'cash' else 'external' end,v_cash_entry_id
    ) returning id into v_entry_id;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'driver_payroll_bonus_added','driver_payroll_entry',v_entry_id::text,
      jsonb_build_object('driver_id',p_driver_id,'amount_cents',v_amount,
        'bonus_source',case when p_paid_from_cash then 'cash' else 'external' end,
        'cash_entry_id',v_cash_entry_id,'note',coalesce(nullif(btrim(p_note),''),'Prime exceptionnelle')));
    return;
  end if;

  v_key := 'payroll:payment:'||p_driver_id::text||':'||p_action_id::text||':%';
  if exists(select 1 from public.driver_payroll_entries e where e.driver_id=p_driver_id and e.idempotency_key like v_key) then return; end if;

  select coalesce(sum(case when e.entry_type='payment' then -e.amount_cents when e.entry_type='salary' then e.amount_cents else 0 end),0)::bigint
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
      sum(case when e.entry_type='payment' then -e.amount_cents when e.entry_type='salary' then e.amount_cents else 0 end)::bigint as due_cents
    from public.driver_payroll_entries e
    where e.driver_id=p_driver_id
    group by e.period_start,e.period_end
    having sum(case when e.entry_type='payment' then -e.amount_cents when e.entry_type='salary' then e.amount_cents else 0 end)>0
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

create or replace function public._guard_payroll_payment_after_tour_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_open_tour_id uuid;
begin
  if new.entry_type <> 'payment' and not (new.entry_type='bonus' and new.bonus_source='cash') then
    return new;
  end if;
  select t.id into v_open_tour_id
  from public.tours t
  where t.driver_id=new.driver_id and t.status in ('planned','in_progress','submitted')
  order by t.created_at desc limit 1 for update;
  if v_open_tour_id is not null then
    raise exception 'driver_has_open_tour'
      using errcode='23514',detail='Close the driver tour and record its cash remittance before recording a cash payout.';
  end if;
  return new;
end;
$$;
revoke all on function public._guard_payroll_payment_after_tour_close() from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
