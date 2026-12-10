-- A closure approval records the amount physically received from the driver.
-- Keeping this in the same transaction prevents approvals without a cash entry
-- and prevents duplicate remittances on retries.
drop function if exists public.review_tour_closure(uuid, boolean, text);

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

  if p_approved then
    v_received_cents := round(p_received_amount * 100)::bigint;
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
