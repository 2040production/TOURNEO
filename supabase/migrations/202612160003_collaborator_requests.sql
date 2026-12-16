begin;
create table public.collaborator_requests (
 id uuid primary key default gen_random_uuid(),
 collaborator_id uuid not null references public.profiles(id),
 request_key uuid not null unique,
 items jsonb not null,
 amount_cents bigint not null check(amount_cents>0),
 status text not null default 'pending' check(status in ('pending','approved','rejected')),
 entry_id uuid references public.collaborator_entries(id),
 created_at timestamptz not null default now(),
 reviewed_at timestamptz,
 reviewed_by uuid references public.profiles(id)
);
alter table public.collaborator_requests enable row level security;
revoke all on public.collaborator_requests from public,anon,authenticated;
grant select on public.collaborator_requests to authenticated;
create policy collaborator_requests_read on public.collaborator_requests for select to authenticated
 using ((select public.is_admin()) or (collaborator_id=(select auth.uid()) and (select public.is_active_user())));

create function public.request_collaborator_supply(p_items jsonb,p_key uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); r uuid; i jsonb; p public.products%rowtype; q numeric;
 lines jsonb:='[]'; total bigint:=0; seen uuid[]:='{}';
begin
 if u is null or not exists(select 1 from public.profiles where id=u and active and role='collaborator') then
  raise exception 'collaborator_required' using errcode='42501'; end if;
 select id into r from public.collaborator_requests where request_key=p_key and collaborator_id=u;
 if found then return r; end if;
 if p_key is null or p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 50 then raise exception 'invalid_items'; end if;
 for i in select value from jsonb_array_elements(p_items) loop
  select * into p from public.products where id=(i->>'product_id')::uuid and active;
  if not found or p.id=any(seen) then raise exception 'invalid_product'; end if;
  q:=(i->>'quantity')::numeric;
  if q is null or q<=0 or q>100000 or q<>round(q,3) then raise exception 'invalid_quantity'; end if;
  seen:=array_append(seen,p.id);
  total:=total+round(q*p.default_price*100)::bigint;
  lines:=lines||jsonb_build_array(jsonb_build_object('product_id',p.id,'name',p.name,'unit',p.unit,'quantity',q,'unit_price_cents',p.default_price*100));
 end loop;
 insert into public.collaborator_requests(collaborator_id,request_key,items,amount_cents)
 values(u,p_key,lines,total) returning id into r;
 return r;
end $$;
create function public.admin_review_collaborator_request(p_id uuid,p_approve boolean)
returns void language plpgsql security definer set search_path='' as $$
declare r public.collaborator_requests%rowtype; e uuid;
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 select * into r from public.collaborator_requests where id=p_id for update;
 if not found then raise exception 'request_not_found'; end if;
 if r.status<>'pending' then return; end if;
 if p_approve is null then raise exception 'decision_required'; end if;
 if p_approve then
  e:=public.admin_record_collaborator_entry(r.collaborator_id,'supply',null,r.items,'Demande collaborateur '||r.id::text,r.id);
 end if;
 update public.collaborator_requests set status=case when p_approve then 'approved' else 'rejected' end,
 entry_id=e,reviewed_at=now(),reviewed_by=auth.uid() where id=p_id;
end $$;
revoke all on function public.request_collaborator_supply(jsonb,uuid),public.admin_review_collaborator_request(uuid,boolean) from public,anon;
grant execute on function public.request_collaborator_supply(jsonb,uuid),public.admin_review_collaborator_request(uuid,boolean) to authenticated;
revoke execute on function public.admin_assign_collaborator_order(uuid,uuid,uuid),public.admin_fulfill_collaborator_order(uuid,uuid),public.admin_cancel_collaborator_assignment(uuid) from authenticated;
notify pgrst,'reload schema';
commit;
