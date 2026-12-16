begin;
create table public.collaborator_addresses (
 user_id uuid primary key references public.profiles(id),
 address text not null check(length(btrim(address)) between 5 and 500),
 updated_at timestamptz not null default now()
);
alter table public.collaborator_addresses enable row level security;
revoke all on public.collaborator_addresses from public,anon,authenticated;
grant select,insert,update on public.collaborator_addresses to authenticated;
create policy own_address on public.collaborator_addresses for all to authenticated
 using(user_id=(select auth.uid()) and (select public.is_active_user()))
 with check(user_id=(select auth.uid()) and exists(select 1 from public.profiles where id=(select auth.uid()) and role='collaborator' and active));
alter table public.collaborator_requests add column address text;
create function public.request_collaborator_supply_with_address(p_items jsonb,p_key uuid,p_address text)
returns uuid language plpgsql security definer set search_path='' as $$
declare r uuid; a text:=btrim(p_address);
begin
 if a is null or length(a) not between 5 and 500 then raise exception 'address_required'; end if;
 r:=public.request_collaborator_supply(p_items,p_key);
 update public.collaborator_requests set address=a where id=r and collaborator_id=(select auth.uid()) and address is null;
 insert into public.collaborator_addresses(user_id,address) values((select auth.uid()),a)
 on conflict(user_id) do update set address=excluded.address,updated_at=now();
 return r;
end $$;
revoke all on function public.request_collaborator_supply_with_address(jsonb,uuid,text) from public,anon;
grant execute on function public.request_collaborator_supply_with_address(jsonb,uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
