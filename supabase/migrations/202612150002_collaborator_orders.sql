begin;
create table public.collaborator_order_assignments (
  order_id uuid primary key references public.orders(id) on delete restrict,
  collaborator_id uuid not null references public.profiles(id),
  status text not null default 'assigned' check(status in ('assigned','fulfilled','cancelled')),
  entry_id uuid references public.collaborator_entries(id),
  assigned_at timestamptz not null default now(),
  fulfilled_at timestamptz
);
alter table public.collaborator_order_assignments enable row level security;
revoke all on public.collaborator_order_assignments from public,anon,authenticated;
grant select on public.collaborator_order_assignments to authenticated;
create policy collab_assign_read on public.collaborator_order_assignments for select to authenticated
  using ((select public.is_admin()) or (collaborator_id=(select auth.uid()) and (select public.is_active_user())));
create policy collab_order_read on public.orders for select to authenticated
  using (exists(select 1 from public.collaborator_order_assignments a where a.order_id=orders.id and a.collaborator_id=(select auth.uid()) and (select public.is_active_user())));
create policy collab_order_items_read on public.order_items for select to authenticated
  using (exists(select 1 from public.collaborator_order_assignments a where a.order_id=order_items.order_id and a.collaborator_id=(select auth.uid()) and (select public.is_active_user())));
create function public.guard_collaborator_order() returns trigger
language plpgsql security definer set search_path='' as $$
declare s text;
begin
  select status into s from public.collaborator_order_assignments where order_id=new.id;
  if s='assigned' and (new.assigned_driver_id is not null or new.tour_id is not null or new.status<>'assigned') then
    raise exception 'collaborator_assignment_active' using errcode='23514';
  end if;
  return new;
end $$;
create trigger guard_collaborator_order before update on public.orders
  for each row execute function public.guard_collaborator_order();

create function public.admin_assign_collaborator_order(p_collaborator uuid,p_order uuid,p_cali uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare c public.cali29_confirmed_orders%rowtype; o public.orders%rowtype; v_id uuid; v_address text;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  perform 1 from public.profiles where id=p_collaborator and role='collaborator' and active for update;
  if not found then raise exception 'collaborator_not_found'; end if;
  if (p_order is null)=(p_cali is null) then raise exception 'one_order_required'; end if;
  if p_cali is not null then
    select * into c from public.cali29_confirmed_orders where id=p_cali for update;
    if not found or c.workflow_status<>'validated' then raise exception 'order_not_available'; end if;
    v_id:=coalesce(c.operational_order_id,c.linked_tourneo_order_id);
    if v_id is null then
      if jsonb_array_length(c.items)=0 or exists(select 1 from jsonb_array_elements(c.items) i where public.cali29_product_id(i->>'name') is null or public.cali29_stock_quantity(i)<=0) then
        raise exception 'product_mapping_required';
      end if;
      v_address:=concat_ws(' ',nullif(btrim(c.delivery->>'adresse'),''),nullif(btrim(c.delivery->>'codePostal'),''),nullif(btrim(c.delivery->>'ville'),''));
      insert into public.orders(customer_name,address,instructions,status,expected_total,source_system,external_reference,created_by)
        values('Commande CALI29',coalesce(nullif(v_address,''),'Adresse à préciser'),coalesce(c.delivery->>'heureSouhaitee',''),'pending',round(c.total*100)::bigint,'cali29',c.external_reference,(select auth.uid())) returning id into v_id;
      insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
        select v_id,p.id,p.name,p.unit,public.cali29_stock_quantity(i),
          round((i->>'unit_price')::numeric*(i->>'quantity')::numeric/public.cali29_stock_quantity(i)*100,2)
        from jsonb_array_elements(c.items) i join public.products p on p.id=public.cali29_product_id(i->>'name');
    end if;
  else v_id:=p_order;
  end if;
  select * into o from public.orders where id=v_id for update;
  if not found or o.status<>'pending' or o.tour_id is not null or o.assigned_driver_id is not null then raise exception 'order_not_available'; end if;
  if exists(select 1 from public.collaborator_order_assignments where order_id=v_id and status<>'cancelled') then raise exception 'order_already_assigned'; end if;
  if not exists(select 1 from public.order_items where order_id=v_id) or exists(select 1 from public.order_items where order_id=v_id and product_id is null) then raise exception 'product_mapping_required'; end if;
  insert into public.collaborator_order_assignments(order_id,collaborator_id) values(v_id,p_collaborator)
    on conflict(order_id) do update set collaborator_id=excluded.collaborator_id,status='assigned',entry_id=null,assigned_at=now(),fulfilled_at=null;
  update public.orders set status='assigned',updated_at=now() where id=v_id;
  if p_cali is not null then
    update public.cali29_confirmed_orders set workflow_status='assigned',operational_order_id=v_id,linked_tourneo_order_id=v_id where id=p_cali;
  end if;
  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
    values(v_id,(select auth.uid()),'collaborator_assigned','pending','assigned',jsonb_build_object('collaborator_id',p_collaborator));
  return v_id;
end $$;

create function public.admin_fulfill_collaborator_order(p_order uuid,p_action uuid)
returns void language plpgsql security definer set search_path='' as $$
declare a public.collaborator_order_assignments%rowtype; v_items jsonb; v_entry uuid;
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  select * into a from public.collaborator_order_assignments where order_id=p_order for update;
  if not found then raise exception 'assignment_not_found'; end if;
  if a.status='fulfilled' then return; end if;
  if a.status<>'assigned' then raise exception 'order_not_available'; end if;
  perform 1 from public.orders where id=p_order and status='assigned' and tour_id is null and assigned_driver_id is null for update;
  if not found then raise exception 'order_not_available'; end if;
  if exists(select 1 from public.order_items where order_id=p_order and product_id is null) then raise exception 'product_mapping_required'; end if;
  if exists(select 1 from public.order_items where order_id=p_order group by product_id having min(unit_price)<>max(unit_price)) then raise exception 'mixed_unit_prices'; end if;
  select jsonb_agg(jsonb_build_object('product_id',product_id,'quantity',qty,'unit_price_cents',price))
    into v_items from (select product_id,sum(quantity) qty,min(unit_price) price from public.order_items where order_id=p_order group by product_id) s;
  v_entry:=public.admin_record_collaborator_entry(a.collaborator_id,'supply',null,v_items,'Commande #'||p_order::text,p_action);
  update public.collaborator_order_assignments set status='fulfilled',entry_id=v_entry,fulfilled_at=now() where order_id=p_order;
  update public.orders set status='delivered',collected_amount=0,delivered_at=now(),updated_at=now() where id=p_order;
  insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
    values(p_order,(select auth.uid()),'collaborator_fulfilled','assigned','delivered',jsonb_build_object('entry_id',v_entry));
end $$;

create function public.admin_cancel_collaborator_assignment(p_order uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  update public.collaborator_order_assignments set status='cancelled' where order_id=p_order and status='assigned';
  if not found then raise exception 'order_not_available'; end if;
  update public.orders set status='pending',updated_at=now() where id=p_order and status='assigned' and tour_id is null and assigned_driver_id is null;
  if not found then raise exception 'order_not_available'; end if;
  update public.cali29_confirmed_orders set workflow_status='validated' where operational_order_id=p_order or linked_tourneo_order_id=p_order;
end $$;
revoke all on function public.admin_assign_collaborator_order(uuid,uuid,uuid),public.admin_fulfill_collaborator_order(uuid,uuid),public.admin_cancel_collaborator_assignment(uuid) from public,anon;
grant execute on function public.admin_assign_collaborator_order(uuid,uuid,uuid),public.admin_fulfill_collaborator_order(uuid,uuid),public.admin_cancel_collaborator_assignment(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
