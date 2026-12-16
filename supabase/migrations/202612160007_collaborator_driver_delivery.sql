begin;
alter table public.orders drop constraint orders_source_system_check;
alter table public.orders add constraint orders_source_system_check check(source_system in ('tourneo','cali29','collaborator'));
alter table public.orders add column collaborator_request_id uuid unique references public.collaborator_requests(id);
alter table public.orders add constraint collaborator_order_link_check check ((source_system='collaborator')=(collaborator_request_id is not null));

create table public.collaborator_delivery_declarations (
 order_id uuid primary key references public.orders(id),
 driver_id uuid not null references public.profiles(id),
 amount_cents bigint not null check(amount_cents>0),
 status text not null default 'pending' check(status in ('pending','approved','rejected')),
 declared_at timestamptz not null default now(), reviewed_at timestamptz,
 reviewed_by uuid references public.profiles(id), entry_id uuid references public.collaborator_entries(id)
);
alter table public.collaborator_delivery_declarations enable row level security;
revoke all on public.collaborator_delivery_declarations from public,anon,authenticated;
grant select on public.collaborator_delivery_declarations to authenticated;
create policy delivery_declaration_read on public.collaborator_delivery_declarations for select to authenticated
 using ((select public.is_admin()) or (driver_id=(select auth.uid()) and (select public.is_active_user())));
create policy collaborator_request_order_read on public.orders for select to authenticated using
 (exists(select 1 from public.collaborator_requests r where r.id=orders.collaborator_request_id and r.collaborator_id=(select auth.uid()) and (select public.is_active_user())));
create policy collaborator_request_items_read on public.order_items for select to authenticated using
 (exists(select 1 from public.orders o join public.collaborator_requests r on r.id=o.collaborator_request_id where o.id=order_items.order_id and r.collaborator_id=(select auth.uid()) and (select public.is_active_user())));

create function public.admin_dispatch_collaborator_request(p_request uuid,p_driver uuid,p_tour uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare r public.collaborator_requests%rowtype; t public.tours%rowtype; oid uuid; n text;
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 select * into r from public.collaborator_requests where id=p_request for update;
 if not found or r.status<>'approved' or r.entry_id is null then raise exception 'request_not_approved'; end if;
 select id into oid from public.orders where collaborator_request_id=p_request;
 if found then return oid; end if;
 if not exists(select 1 from public.profiles where id=p_driver and role='driver' and active) then raise exception 'active_driver_required'; end if;
 select * into t from public.tours where id=p_tour and driver_id=p_driver for update;
 if not found or t.status not in ('planned','in_progress') then raise exception 'invalid_tour'; end if;
 if nullif(btrim(r.address),'') is null then raise exception 'address_required'; end if;
 select full_name into n from public.profiles where id=r.collaborator_id;
 insert into public.orders(customer_name,address,status,assigned_driver_id,tour_id,expected_total,source_system,collaborator_request_id,created_by)
 values(n,r.address,'assigned',p_driver,p_tour,r.amount_cents,'collaborator',r.id,(select auth.uid())) returning id into oid;
 insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
 select oid,(i->>'product_id')::uuid,i->>'name',i->>'unit',(i->>'quantity')::numeric,(i->>'unit_price_cents')::bigint
 from jsonb_array_elements(r.items) i;
 insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
 values(oid,(select auth.uid()),'assigned',null,'assigned',jsonb_build_object('driver_id',p_driver,'tour_id',p_tour,'request_id',r.id));
 return oid;
end $$;

-- Generic order actions must never finalize this delivery or reserve the driver's stock.
create function public.guard_collaborator_delivery() returns trigger language plpgsql set search_path='' as $$
begin
 if old.source_system='collaborator' then
  if new.source_system is distinct from old.source_system or new.collaborator_request_id is distinct from old.collaborator_request_id
   or new.assigned_driver_id is distinct from old.assigned_driver_id or new.tour_id is distinct from old.tour_id then
   raise exception 'collaborator_delivery_locked'; end if;
  if not (old.status='assigned' and new.status='in_delivery') then
   if not (old.status='in_delivery' and new.status='delivered' and exists(
    select 1 from public.collaborator_delivery_declarations d where d.order_id=old.id and d.status='approved')) then
    raise exception 'collaborator_delivery_review_required'; end if;
  end if;
 end if;
 return new;
end $$;
create trigger guard_collaborator_delivery before update on public.orders for each row execute function public.guard_collaborator_delivery();

create function public.driver_declare_collaborator_delivery(p_order uuid,p_amount_cents bigint)
returns void language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; d public.collaborator_delivery_declarations%rowtype;
begin
 if not (select public.is_active_user()) then raise exception 'active_user_required' using errcode='42501'; end if;
 select * into o from public.orders where id=p_order for update;
 if not found or o.source_system<>'collaborator' or o.assigned_driver_id is distinct from (select auth.uid()) or o.status<>'in_delivery' then
  raise exception 'order_not_available' using errcode='42501'; end if;
 if p_amount_cents is null or p_amount_cents<=0 or p_amount_cents>o.expected_total then raise exception 'invalid_amount'; end if;
 select * into d from public.collaborator_delivery_declarations where order_id=p_order for update;
 if found and d.status in ('pending','approved') then
  if d.amount_cents=p_amount_cents then return; end if;
  raise exception 'declaration_already_pending'; end if;
 insert into public.collaborator_delivery_declarations(order_id,driver_id,amount_cents) values(p_order,o.assigned_driver_id,p_amount_cents)
 on conflict(order_id) do update set amount_cents=excluded.amount_cents,status='pending',declared_at=now(),reviewed_at=null,reviewed_by=null,entry_id=null;
 insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
 values(p_order,(select auth.uid()),'collaborator_payment_declared',o.status,o.status,jsonb_build_object('amount_cents',p_amount_cents));
end $$;

create function public.admin_review_collaborator_delivery(p_order uuid,p_approve boolean)
returns void language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; d public.collaborator_delivery_declarations%rowtype; r public.collaborator_requests%rowtype; e uuid;
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 if p_approve is null then raise exception 'decision_required'; end if;
 select * into o from public.orders where id=p_order for update;
 if not found or o.source_system<>'collaborator' then raise exception 'order_not_found'; end if;
 select * into d from public.collaborator_delivery_declarations where order_id=p_order for update;
 if not found then raise exception 'declaration_not_found'; end if;
 if d.status='approved' and p_approve then return; end if;
 if d.status<>'pending' or o.status<>'in_delivery' then raise exception 'declaration_not_pending'; end if;
 select * into r from public.collaborator_requests where id=o.collaborator_request_id for update;
 if p_approve then
  e:=public.admin_record_collaborator_entry(r.collaborator_id,'payment',d.amount_cents,'[]'::jsonb,'Encaissement commande #'||o.order_number::text,p_order);
  update public.collaborator_delivery_declarations set status='approved',entry_id=e,reviewed_at=now(),reviewed_by=(select auth.uid()) where order_id=p_order;
  update public.orders set status='delivered',collected_amount=d.amount_cents,delivered_at=now(),updated_at=now() where id=p_order;
  insert into public.cash_entries(tour_id,order_id,entry_type,amount,note,created_by,idempotency_key)
  values(o.tour_id,p_order,'collection',d.amount_cents,'Encaissement collaborateur validé',d.driver_id,'collab-delivery:'||p_order::text);
 else
  update public.collaborator_delivery_declarations set status='rejected',reviewed_at=now(),reviewed_by=(select auth.uid()) where order_id=p_order;
 end if;
 insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
 values(p_order,(select auth.uid()),case when p_approve then 'delivered' else 'collaborator_payment_rejected' end,o.status,
 case when p_approve then 'delivered' else o.status end,jsonb_build_object('amount_cents',d.amount_cents,'entry_id',e));
end $$;
revoke all on function public.admin_dispatch_collaborator_request(uuid,uuid,uuid),public.driver_declare_collaborator_delivery(uuid,bigint),public.admin_review_collaborator_delivery(uuid,boolean),public.guard_collaborator_delivery() from public,anon;
grant execute on function public.admin_dispatch_collaborator_request(uuid,uuid,uuid),public.driver_declare_collaborator_delivery(uuid,bigint),public.admin_review_collaborator_delivery(uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
