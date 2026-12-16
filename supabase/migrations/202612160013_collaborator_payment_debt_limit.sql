begin;
do $$
declare definition text; corrected text;
begin
 select pg_get_functiondef('public.driver_declare_collaborator_delivery(uuid,bigint)'::regprocedure) into definition;
 corrected:=replace(definition,'p_amount_cents>o.expected_total','p_amount_cents>(select coalesce(sum(e.amount_cents),0) from public.collaborator_entries e join public.collaborator_requests r on r.collaborator_id=e.collaborator_id where r.id=o.collaborator_request_id)');
 if corrected=definition then raise exception 'Expected amount limit not found'; end if;
 corrected:=replace(corrected,' if p_amount_cents is null', ' perform 1 from public.profiles p join public.collaborator_requests r on r.collaborator_id=p.id where r.id=o.collaborator_request_id for update of p;
 if p_amount_cents is null');
 execute corrected;
end $$;
notify pgrst,'reload schema';
commit;
