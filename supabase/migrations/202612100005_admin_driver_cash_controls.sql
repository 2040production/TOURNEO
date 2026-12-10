begin;

alter table public.cash_entries
  add column if not exists driver_id uuid references public.profiles(id);

update public.cash_entries c
set driver_id = t.driver_id
from public.tours t
where c.tour_id = t.id
  and c.driver_id is null;

alter table public.cash_entries
  alter column tour_id drop not null,
  alter column driver_id set not null;

alter table public.cash_entries
  drop constraint if exists cash_entries_entry_type_check,
  drop constraint if exists cash_entries_check,
  drop constraint if exists cash_entries_amount_check;

alter table public.cash_entries
  add constraint cash_entries_entry_type_check
    check (entry_type in ('collection', 'remittance', 'expense', 'adjustment', 'refund', 'payout')),
  add constraint cash_entries_amount_check
    check (
      (entry_type in ('collection', 'refund') and amount >= 0)
      or (entry_type in ('remittance', 'expense', 'adjustment', 'payout') and amount <> 0)
    );

create index if not exists cash_entries_driver_date_idx
  on public.cash_entries(driver_id, created_at desc);

create or replace function public.set_cash_entry_driver_from_tour()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.driver_id is null and new.tour_id is not null then
    select t.driver_id into new.driver_id
    from public.tours t
    where t.id = new.tour_id;
  end if;
  return new;
end;
$$;

drop trigger if exists cash_entries_set_driver_from_tour on public.cash_entries;
create trigger cash_entries_set_driver_from_tour
before insert or update of tour_id on public.cash_entries
for each row execute function public.set_cash_entry_driver_from_tour();

drop policy if exists cash_entries_read_own_tour_or_admin on public.cash_entries;
create policy cash_entries_read_own_tour_or_admin on public.cash_entries
for select to authenticated
using (
  (driver_id = (select auth.uid()) and (select public.is_active_user()))
  or (select public.is_admin())
);

create or replace function public.admin_record_driver_cash_movement(
  p_driver_id uuid,
  p_entry_type text,
  p_amount numeric,
  p_note text default ''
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
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  if p_entry_type is null or p_entry_type not in ('remittance', 'payout') then
    raise exception 'invalid_cash_entry_type' using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'positive_amount_required' using errcode = '22023';
  end if;
  v_amount_cents := round(p_amount * 100)::bigint;
  if v_amount_cents <= 0 then
    raise exception 'positive_amount_required' using errcode = '22023';
  end if;

  perform 1
  from public.profiles p
  where p.id = p_driver_id and p.role = 'driver'
  for update;
  if not found then
    raise exception 'driver_not_found' using errcode = '22023';
  end if;

  select coalesce(sum(
    case
      when c.entry_type in ('collection', 'adjustment') then c.amount
      else -abs(c.amount)
    end
  ), 0)::bigint
  into v_balance_cents
  from public.cash_entries c
  where c.driver_id = p_driver_id;

  if v_balance_cents < v_amount_cents then
    raise exception 'insufficient_driver_cash' using errcode = '23514';
  end if;

  insert into public.cash_entries(driver_id, entry_type, amount, note, created_by)
  values (
    p_driver_id,
    p_entry_type,
    v_amount_cents,
    coalesce(nullif(btrim(p_note), ''), case when p_entry_type = 'remittance' then 'Remise reçue' else 'Prime / rémunération versée' end),
    (select auth.uid())
  )
  returning id into v_entry_id;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, new_data)
  values (
    (select auth.uid()),
    case when p_entry_type = 'remittance' then 'driver_cash_remittance_recorded' else 'driver_cash_payout_recorded' end,
    'cash_entry',
    v_entry_id::text,
    jsonb_build_object('driver_id', p_driver_id, 'entry_type', p_entry_type, 'amount_cents', v_amount_cents, 'balance_before_cents', v_balance_cents)
  );
end;
$$;

revoke all on function public.admin_record_driver_cash_movement(uuid, text, numeric, text) from public, anon;
grant execute on function public.admin_record_driver_cash_movement(uuid, text, numeric, text) to authenticated;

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
  v_received_cents bigint;
  v_balance_cents bigint;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  if p_approved is null then
    raise exception 'review_decision_required' using errcode = '22023';
  end if;
  if p_approved and (p_received_amount is null or p_received_amount < 0) then
    raise exception 'valid_received_amount_required' using errcode = '22023';
  end if;

  select * into v_closure
  from public.tour_closures c
  where c.id = p_closure_id
  for update;
  if not found or v_closure.status <> 'submitted' then
    raise exception 'closure_not_reviewable' using errcode = '22023';
  end if;

  perform 1 from public.profiles p where p.id = v_closure.driver_id for update;
  if not found then
    raise exception 'driver_not_found' using errcode = '22023';
  end if;

  if p_approved then
    v_received_cents := round(p_received_amount * 100)::bigint;
    select coalesce(sum(
      case
        when c.entry_type in ('collection', 'adjustment') then c.amount
        else -abs(c.amount)
      end
    ), 0)::bigint
    into v_balance_cents
    from public.cash_entries c
    where c.driver_id = v_closure.driver_id;

    if v_received_cents > v_balance_cents then
      raise exception 'insufficient_driver_cash' using errcode = '23514';
    end if;

    update public.tour_closures c
    set status = 'approved',
        actual_cash = v_received_cents,
        reviewer_note = coalesce(p_note, ''),
        reviewed_by = (select auth.uid()),
        reviewed_at = now()
    where c.id = p_closure_id;

    if v_received_cents > 0 then
      insert into public.cash_entries(tour_id, entry_type, amount, note, created_by)
      values (
        v_closure.tour_id,
        'remittance',
        v_received_cents,
        'Remise reçue et validée par l’administrateur',
        (select auth.uid())
      );
    end if;
  else
    update public.tour_closures c
    set status = 'rejected',
        reviewer_note = coalesce(p_note, ''),
        reviewed_by = (select auth.uid()),
        reviewed_at = now()
    where c.id = p_closure_id;
  end if;

  update public.tours t
  set status = case when p_approved then 'closed' else 'in_progress' end,
      closed_at = case when p_approved then t.closed_at else null end,
      updated_at = now()
  where t.id = v_closure.tour_id;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, old_data, new_data)
  values (
    (select auth.uid()),
    'tour_closure_reviewed',
    'tour_closure',
    p_closure_id::text,
    to_jsonb(v_closure),
    jsonb_build_object(
      'approved', p_approved,
      'note', coalesce(p_note, ''),
      'received_amount_cents', case when p_approved then v_received_cents else null end
    )
  );
end;
$$;

revoke all on function public.review_tour_closure(uuid, boolean, text, numeric) from public, anon;
grant execute on function public.review_tour_closure(uuid, boolean, text, numeric) to authenticated;

commit;
