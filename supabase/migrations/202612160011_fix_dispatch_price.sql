begin;
do $$
declare definition text; corrected text;
begin
 select pg_get_functiondef('public.admin_dispatch_collaborator_request(uuid,uuid,uuid)'::regprocedure) into definition;
 corrected:=replace(definition, '(i->>''unit_price_cents'')::bigint', 'round((i->>''unit_price_cents'')::numeric)::bigint');
 if corrected=definition then raise exception 'Expected price conversion not found'; end if;
 execute corrected;
end $$;
notify pgrst,'reload schema';
commit;
