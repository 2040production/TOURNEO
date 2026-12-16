begin;
create or replace function public.request_collaborator_supply(p_items jsonb,p_key uuid)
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
  if p.default_price<=0 then raise exception 'product_price_required'; end if;
  total:=total+round(q*p.default_price)::bigint;
  lines:=lines||jsonb_build_array(jsonb_build_object('product_id',p.id,'name',p.name,'unit',p.unit,'quantity',q,'unit_price_cents',p.default_price));
 end loop;
 insert into public.collaborator_requests(collaborator_id,request_key,items,amount_cents)
 values(u,p_key,lines,total) returning id into r;
 return r;
end $$;
create or replace function public.admin_set_collaborator_product_price(p_id uuid,p_cents bigint)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 if p_cents is null or p_cents<=0 then raise exception 'invalid_price'; end if;
 update public.products set default_price=p_cents,updated_at=now() where id=p_id;
 if not found then raise exception 'product_not_found'; end if;
end $$;
revoke all on function public.admin_set_collaborator_product_price(uuid,bigint) from public,anon;
grant execute on function public.admin_set_collaborator_product_price(uuid,bigint) to authenticated;
notify pgrst,'reload schema';
commit;
