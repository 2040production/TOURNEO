begin;
alter table public.driver_payroll_entries drop constraint driver_payroll_entries_entry_type_check,
 add constraint driver_payroll_entries_entry_type_check check(entry_type in ('salary','payment','bonus','deduction') and
 (entry_type<>'deduction' or (btrim(note)<>'' and period_start is not null and cash_entry_id is null)));
do $patch$
declare f text; s text; orig text;
begin
 foreach f in array array['driver_payroll_snapshot','admin_record_driver_payroll_movement','admin_get_net_profit','admin_get_date_profit','admin_get_session_profit'] loop
 select pg_get_functiondef(oid) into strict s from pg_proc where pronamespace='public'::regnamespace and proname=f;
 orig:=s;
 if f like '%profit' then
  s:=replace(s,'sum(amount_cents)','sum(case when entry_type=''deduction'' then -amount_cents else amount_cents end)');
  s:=replace(s,'driver_payroll_entries where entry_type=''bonus''','driver_payroll_entries where entry_type in (''bonus'',''deduction'')');
 else
  s:=replace(s,'e.entry_type=''payment'' then -e.amount_cents','e.entry_type in (''payment'',''deduction'') then -e.amount_cents');
 end if;
 if s=orig then raise exception 'Unexpected definition %',f;end if;
 if f='admin_record_driver_payroll_movement' then
  s:=replace(s,'p_entry_type not in (''bonus'',''payment'')','p_entry_type not in (''bonus'',''payment'',''deduction'')');
  s:=replace(s,'if p_entry_type=''bonus'' then',$branch$if p_entry_type='deduction' then
    if coalesce(btrim(p_note),'')='' or length(p_note)>250 or p_paid_from_cash then raise exception 'invalid_deduction';end if;
    v_key:='payroll:deduction:'||p_driver_id||':'||p_action_id;
    if exists(select from public.driver_payroll_entries where idempotency_key=v_key) then return;end if;
    select period_start,period_end into strict v_start,v_end from public.driver_payroll_entries
    where driver_id=p_driver_id and entry_type='salary' and (now() at time zone 'Europe/Paris')::date between period_start and period_end;
    if v_amount>(public.driver_payroll_snapshot(p_driver_id)->>'current_period_due_cents')::bigint then raise exception 'payment_exceeds_payroll_due';end if;
    insert into public.driver_payroll_entries(driver_id,entry_type,amount_cents,period_start,period_end,note,created_by,idempotency_key)
    values(p_driver_id,'deduction',v_amount,v_start,v_end,btrim(p_note),auth.uid(),v_key);
    return;
  end if;
  if p_entry_type='bonus' then$branch$);
 end if;
 execute s;
 end loop;
end $patch$;
commit;
