begin;
alter table public.collaborator_requests add column desired_time time;
create function public.request_collaborator_supply_with_time(p_items jsonb,p_key uuid,p_address text,p_save_address boolean,p_time time)
returns uuid language plpgsql security definer set search_path='' as $$
declare r uuid;
begin
 r:=public.request_collaborator_supply_address_optin(p_items,p_key,p_address,p_save_address);
 update public.collaborator_requests set desired_time=p_time where id=r and collaborator_id=(select auth.uid()) and status='pending';
 return r;
end $$;
create function public.set_collaborator_order_time() returns trigger
language plpgsql security definer set search_path='' as $$
declare t time;
begin
 if new.source_system='collaborator' then
  select desired_time into t from public.collaborator_requests where id=new.collaborator_request_id;
  if t is not null then new.instructions:='Heure souhaitée : '||to_char(t,'HH24:MI'); end if;
 end if;
 return new;
end $$;
create trigger set_collaborator_order_time before insert on public.orders for each row execute function public.set_collaborator_order_time();
revoke all on function public.request_collaborator_supply_with_time(jsonb,uuid,text,boolean,time),public.set_collaborator_order_time() from public,anon;
grant execute on function public.request_collaborator_supply_with_time(jsonb,uuid,text,boolean,time) to authenticated;
notify pgrst,'reload schema';
commit;
