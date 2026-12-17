
begin;
grant execute on function public.enqueue_web_push(uuid,text,text,text) to service_role;
create function public.relay_cali_push(p_driver uuid,p_event text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if p_event !~ '^cali-message:[0-9a-f-]{36}$' then raise exception 'invalid_event'; end if;
 if exists(select 1 from public.profiles where id=p_driver and active and role='driver') then
  perform public.enqueue_web_push(p_driver,p_event,'Nouveau message','Une discussion de commande CALI29 a été mise à jour.');
 end if;
end $$;
revoke all on function public.relay_cali_push(uuid,text) from public,anon,authenticated;
grant execute on function public.relay_cali_push(uuid,text) to service_role;
commit;
