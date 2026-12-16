begin;
create table public.order_holds (
 reference text primary key, order_id uuid references public.orders(id) on delete cascade,
 driver_id uuid references public.profiles(id), active boolean not null default true,
 reason text not null default '', updated_at timestamptz not null default now()
);
alter table public.order_holds enable row level security;
create policy order_holds_read on public.order_holds for select to authenticated using (
 (select public.is_admin()) or (select public.is_active_user()) and driver_id=(select auth.uid()));
grant select on public.order_holds to authenticated,service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('order-hold-photos','order-hold-photos',false,1048576,array['image/jpeg','image/png','image/webp'])
on conflict(id) do nothing;
create policy hold_photo_read on storage.objects for select to authenticated using (
 bucket_id='order-hold-photos' and exists(select 1 from public.order_holds h
 where h.reference=(storage.foldername(name))[1] and ((select public.is_admin()) or h.driver_id=(select auth.uid()))));
create policy hold_photo_upload on storage.objects for insert to authenticated with check (
 bucket_id='order-hold-photos' and (select public.is_admin()) and (storage.foldername(name))[1] ~ '^[A-Za-z0-9_-]+$');
create table public.order_hold_photos (
 reference text not null references public.order_holds(reference) on delete cascade,
 path text not null, primary key(reference,path)
);
alter table public.order_hold_photos enable row level security;
create policy hold_photos_read on public.order_hold_photos for select to authenticated using (
 exists(select 1 from public.order_holds h where h.reference=order_hold_photos.reference));
grant select on public.order_hold_photos to authenticated,service_role;
create function public.admin_set_order_hold(p_reference text,p_order uuid,p_active boolean,p_reason text,p_paths text[])
returns void language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; v_ref text; v_driver uuid; path text; v_time timestamptz:=now();
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 if p_order is not null then
  select * into o from public.orders where id=p_order for update;
  if not found or o.status in ('delivered','cancelled') then raise exception 'order_not_active'; end if;
  v_driver:=o.assigned_driver_id;
  select c.external_reference into v_ref from public.cali29_confirmed_orders c
   where c.operational_order_id=p_order or c.linked_tourneo_order_id=p_order limit 1;
  if v_ref is null and o.source_system='cali29' then v_ref:=o.external_reference; end if;
 else
  select external_reference into v_ref from public.cali29_confirmed_orders
   where external_reference=p_reference and workflow_status not in ('delivered','cancelled','refused');
  if not found then raise exception 'order_not_active'; end if;
 end if;
 v_ref:=coalesce(v_ref,'tourneo_'||p_order::text);
 if v_ref !~ '^[A-Za-z0-9_-]+$' then raise exception 'invalid_reference'; end if;
 if p_active is null or length(coalesce(p_reason,''))>500 or cardinality(coalesce(p_paths,array[]::text[]))>4 then raise exception 'invalid_hold'; end if;
 if not p_active and not exists(select 1 from public.order_holds where reference=v_ref and active) then raise exception 'hold_not_active'; end if;
 insert into public.order_holds(reference,order_id,driver_id,active,reason,updated_at)
 values(v_ref,p_order,v_driver,p_active,coalesce(p_reason,''),v_time)
 on conflict(reference) do update set order_id=coalesce(excluded.order_id,order_holds.order_id),
 driver_id=coalesce(excluded.driver_id,order_holds.driver_id),active=excluded.active,reason=excluded.reason,updated_at=excluded.updated_at;
 foreach path in array coalesce(p_paths,array[]::text[]) loop
  if split_part(path,'/',1)<>v_ref or not exists(select 1 from storage.objects where bucket_id='order-hold-photos' and name=path) then raise exception 'invalid_photo'; end if;
  insert into public.order_hold_photos values(v_ref,path) on conflict do nothing;
 end loop;
 if not starts_with(v_ref,'tourneo_') then
  insert into public.cali29_status_sync_outbox(external_reference,operational_order_id,status,event_key)
  values(v_ref,p_order,case when p_active then 'on_hold' else 'hold_released' end,v_ref||':hold:'||v_time::text);
 end if;
end $$;
revoke all on function public.admin_set_order_hold(text,uuid,boolean,text,text[]) from public,anon;
grant execute on function public.admin_set_order_hold(text,uuid,boolean,text,text[]) to authenticated;
create function public.guard_order_hold() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status is distinct from old.status and exists(select 1 from public.order_holds h
 where h.active and (h.order_id=new.id or h.reference=new.external_reference or exists(
 select 1 from public.cali29_confirmed_orders c where c.external_reference=h.reference
 and (c.operational_order_id=new.id or c.linked_tourneo_order_id=new.id))))
 then raise exception 'order_on_hold' using errcode='22023'; end if;
 return new;
end $$;
create trigger guard_order_hold before update of status on public.orders for each row execute function public.guard_order_hold();
revoke all on function public.guard_order_hold() from public,anon,authenticated;
create function public.driver_order_hold_notifications()
returns table(reference text,order_id uuid,active boolean,reason text,updated_at timestamptz)
language sql stable security definer set search_path='' as $$
 select h.reference,h.order_id,h.active,h.reason,h.updated_at from public.order_holds h
 where h.driver_id=(select auth.uid()) and (select public.is_active_user())
 order by h.updated_at desc limit 100;
$$;
revoke all on function public.driver_order_hold_notifications() from public,anon;
grant execute on function public.driver_order_hold_notifications() to authenticated;
notify pgrst,'reload schema';
commit;
