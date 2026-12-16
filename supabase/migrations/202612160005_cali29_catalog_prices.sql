begin;
create table public.cali29_catalog_prices (
 product_id uuid not null references public.products(id),
 quantity numeric not null check(quantity>0),
 total_cents bigint not null check(total_cents>0),
 synced_at timestamptz not null default now(),
 primary key(product_id,quantity)
);
alter table public.cali29_catalog_prices enable row level security;
revoke all on public.cali29_catalog_prices from public,anon,authenticated;
grant select on public.cali29_catalog_prices to authenticated;
create policy catalog_prices_read on public.cali29_catalog_prices for select to authenticated using ((select public.is_active_user()));
create function public.sync_cali29_catalog_prices(p_products jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare p jsonb; t jsonb; pid uuid; q numeric; cents bigint;
begin
 if jsonb_typeof(p_products)<>'array' or jsonb_array_length(p_products)=0 then raise exception 'invalid_catalog'; end if;
 perform pg_advisory_xact_lock(61729005);
 for p in select value from jsonb_array_elements(p_products) loop
  select product_id into pid from public.cali29_product_mappings
  where source_name_key=lower(btrim(p->>'name')) order by (source_unit_key='*') desc limit 1;
  if pid is null then continue; end if;
  delete from public.cali29_catalog_prices where product_id=pid;
  for t in select value from jsonb_array_elements(coalesce(p->'product_prices','[]'::jsonb)) loop
   if t->>'city' is not null then continue; end if;
   q:=(t->>'quantity_min')::numeric; cents:=round((t->>'total_price')::numeric*100)::bigint;
   if q>0 and cents>0 then
    insert into public.cali29_catalog_prices(product_id,quantity,total_cents) values(pid,q,cents)
    on conflict(product_id,quantity) do update set total_cents=excluded.total_cents,synced_at=now();
   end if;
  end loop;
 end loop;
end $$;
revoke all on function public.sync_cali29_catalog_prices(jsonb) from public,anon,authenticated;
grant execute on function public.sync_cali29_catalog_prices(jsonb) to service_role;
create or replace function public.request_collaborator_supply(p_items jsonb,p_key uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); r uuid; i jsonb; p public.products%rowtype; q numeric;
 lines jsonb:='[]'; total bigint:=0; cents bigint; seen uuid[]:='{}';
begin
 if u is null or not exists(select 1 from public.profiles where id=u and active and role='collaborator') then raise exception 'collaborator_required' using errcode='42501'; end if;
 select id into r from public.collaborator_requests where request_key=p_key and collaborator_id=u;
 if found then return r; end if;
 if p_key is null or p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 50 then raise exception 'invalid_items'; end if;
 for i in select value from jsonb_array_elements(p_items) loop
  select * into p from public.products where id=(i->>'product_id')::uuid and active;
  if not found or p.id=any(seen) then raise exception 'invalid_product'; end if;
  q:=(i->>'quantity')::numeric;
  select total_cents into cents from public.cali29_catalog_prices where product_id=p.id and quantity=q;
  if cents is null then raise exception 'catalog_tier_unavailable'; end if;
  seen:=array_append(seen,p.id); total:=total+cents;
  lines:=lines||jsonb_build_array(jsonb_build_object('product_id',p.id,'name',p.name,'unit',p.unit,'quantity',q,'unit_price_cents',cents/q));
 end loop;
 insert into public.collaborator_requests(collaborator_id,request_key,items,amount_cents) values(u,p_key,lines,total) returning id into r;
 return r;
end $$;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.schedule('tourneo-cali29-catalog-prices','*/5 * * * *',
 $$select net.http_post(url:='https://btrzviszmgqeirijyjaw.supabase.co/functions/v1/sync-cali29-catalog',
 headers:=jsonb_build_object('Content-Type','application/json','apikey','sb_publishable_gWSQe9qUVQTOrqsY20Jg_g_zpcW6UHe'),body:='{}'::jsonb);$$);
notify pgrst,'reload schema';
commit;
