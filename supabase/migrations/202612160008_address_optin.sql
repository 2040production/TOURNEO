begin;
create function public.request_collaborator_supply_address_optin(p_items jsonb,p_key uuid,p_address text,p_save_address boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare r uuid; a text:=btrim(p_address);
begin
 if a is null or length(a) not between 5 and 500 then raise exception 'address_required'; end if;
 r:=public.request_collaborator_supply(p_items,p_key);
 update public.collaborator_requests set address=a where id=r and collaborator_id=(select auth.uid()) and address is null;
 if p_save_address then
  insert into public.collaborator_addresses(user_id,address) values((select auth.uid()),a)
  on conflict(user_id) do update set address=excluded.address,updated_at=now();
 end if;
 return r;
end $$;
revoke all on function public.request_collaborator_supply_address_optin(jsonb,uuid,text,boolean) from public,anon;
grant execute on function public.request_collaborator_supply_address_optin(jsonb,uuid,text,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
