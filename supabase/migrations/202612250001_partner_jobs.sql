begin;
alter policy collab_order_read on public.orders using (exists(
 select from public.collaborator_order_assignments a where a.order_id=orders.id and a.status<>'cancelled'
 and a.collaborator_id=(select auth.uid()) and (select public.is_active_user())));
alter policy collab_order_items_read on public.order_items using (exists(
 select from public.collaborator_order_assignments a where a.order_id=order_items.order_id and a.status<>'cancelled'
 and a.collaborator_id=(select auth.uid()) and (select public.is_active_user())));
create table public.partner_stock(
 partner uuid references public.profiles, product uuid references public.products,
 physical numeric(12,3) not null default 0, reserved numeric(12,3) not null default 0,
 primary key(partner,product), check(physical>=reserved and reserved>=0));
create table public.partner_loads(
 id uuid primary key, partner uuid references public.profiles, product uuid references public.products,
 qty numeric(12,3) not null check(qty>0), actor uuid references public.profiles, created_at timestamptz default now());
create table public.partner_jobs(
 id uuid primary key default gen_random_uuid(), oid uuid not null references public.orders,
 partner uuid not null references public.profiles, courier uuid not null references public.profiles,
 mode text not null check(mode in ('own','trusted')), amount bigint not null check(amount>=0),
 items jsonb not null, state text not null default 'assigned' check(state in ('assigned','accepted','reported','sold','removed')),
 created_at timestamptz default now(), updated_at timestamptz default now());
create unique index partner_open on public.partner_jobs(oid) where state<>'removed';
alter table public.partner_stock enable row level security;
alter table public.partner_loads enable row level security;
alter table public.partner_jobs enable row level security;
revoke all on public.partner_stock,public.partner_loads,public.partner_jobs from public,anon,authenticated;

create function public.partner_load(p_id uuid,p_partner uuid,p_product uuid,p_qty numeric)
returns void language plpgsql security definer set search_path='' as $$
begin
 if public.is_admin() is not true then raise exception 'admin_required';end if;
 if p_qty is null or p_qty<=0 or p_qty<>round(p_qty,3) or p_qty>999999999 then raise exception 'invalid_quantity';end if;
 perform 1 from public.profiles where id=p_partner and active and role='collaborator' for update;
 if not found then raise exception 'invalid_partner';end if;
 insert into public.partner_loads values(p_id,p_partner,p_product,p_qty,auth.uid(),now()) on conflict do nothing;
 if not found then
  if exists(select from public.partner_loads where id=p_id and partner=p_partner and product=p_product and qty=p_qty) then return;end if;
  raise exception 'duplicate_action';
 end if;
 update public.stock_balances set quantity_on_hand=quantity_on_hand-p_qty,updated_at=now()
 where location='central' and product_id=p_product and quantity_on_hand-quantity_reserved>=p_qty;
 if not found then raise exception 'insufficient_central_stock';end if;
 insert into public.partner_stock(partner,product,physical) values(p_partner,p_product,p_qty)
 on conflict(partner,product) do update set physical=partner_stock.physical+excluded.physical;
 insert into public.stock_movements(product_id,movement_type,quantity,note,created_by)
 values(p_product,'collaborator_supply',p_qty,'Stock confié sans dette · '||p_partner||' · '||p_id,auth.uid());
end $$;

create function public.partner_assign(p_partner uuid,p_driver uuid,p_mode text,p_order uuid,p_cali uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare k uuid; o public.orders; lines jsonb; x record; jid uuid;
begin
 if public.is_admin() is not true then raise exception 'admin_required';end if;
 if p_driver is not null and not exists(select from public.profiles where id=p_driver and active and role='driver') then raise exception 'invalid_driver';end if;
 k:=public.admin_assign_collaborator_order(p_partner,p_order,p_cali);
 select * into strict o from public.orders where id=k for update;
 if exists(select from public.stock_movements where order_id=k group by product_id,driver_id
  having sum(case movement_type when 'reservation' then quantity when 'release' then -quantity when 'sale' then -quantity else 0 end)>0)
 then raise exception 'existing_reservation';end if;
 if exists(select from public.order_holds where order_id=k and active) then raise exception 'order_on_hold';end if;
 select jsonb_agg(jsonb_build_object('product',product_id,'name',product_name,'qty',quantity,'unit',unit) order by id)
 into lines from public.order_items where order_id=k;
 if p_mode='trusted' then
  for x in select product_id,sum(quantity) q from public.order_items where order_id=k group by product_id order by product_id loop
   update public.partner_stock set reserved=reserved+x.q where partner=p_partner and product=x.product_id and physical-reserved>=x.q;
   if not found then raise exception 'insufficient_partner_stock';end if;
  end loop;
 end if;
 insert into public.partner_jobs(oid,partner,courier,mode,amount,items)
 values(k,p_partner,coalesce(p_driver,p_partner),p_mode,o.expected_total,lines) returning id into jid;
 return jid;
end $$;

create function public.partner_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from public.partner_jobs where oid=old.order_id and state in ('assigned','accepted','reported')) then raise exception 'partner_job_active';end if;
 return new;
end $$;
create trigger partner_guard before update on public.collaborator_order_assignments for each row execute function public.partner_guard();

create function public.partner_step(p_id uuid,p_step text) returns void language plpgsql security definer set search_path='' as $$
declare j public.partner_jobs; o public.orders; x record; eid uuid; next_state text; boss boolean:=public.is_admin();
begin
 if public.is_active_user() is not true then raise exception 'inactive';end if;
 select * into strict j from public.partner_jobs where id=p_id for update;
 if boss is not true and auth.uid() is distinct from j.courier then raise exception 'forbidden';end if;
 if j.state in ('sold','removed') then raise exception 'already_closed';end if;
 select * into strict o from public.orders where id=j.oid and status='assigned' and assigned_driver_id is null and tour_id is null for update;
 if p_step<>'remove' and exists(select from public.order_holds where order_id=j.oid and active) then raise exception 'order_on_hold';end if;
 if p_step='accept' and j.state='assigned' and auth.uid()=j.courier then next_state:='accepted';
 elsif p_step='report' and j.state='accepted' and auth.uid()=j.courier then next_state:='reported';
 elsif p_step='reject' and j.state='assigned' and auth.uid()=j.courier then next_state:='removed';
 elsif p_step='remove' and boss and j.state<>'reported' then next_state:='removed';
 elsif p_step='reopen' and boss and j.state='reported' then next_state:='accepted';
 elsif p_step='sell' and boss and j.state='reported' then next_state:='sold';
 else raise exception 'invalid_transition';end if;
 update public.partner_jobs set state=next_state,updated_at=now() where id=j.id;
 if next_state in ('sold','removed') then
  if j.mode='trusted' then
   for x in select product,sum(qty) q from jsonb_to_recordset(j.items) as t(product uuid,qty numeric) group by product order by product loop
    update public.partner_stock set reserved=reserved-x.q,physical=physical-case when next_state='sold' then x.q else 0 end
     where partner=j.partner and product=x.product and reserved>=x.q;
    if not found then raise exception 'reservation_invalid';end if;
   end loop;
  end if;
  if next_state='removed' then
   update public.collaborator_order_assignments set status='cancelled' where order_id=j.oid and collaborator_id=j.partner and status='assigned';
   if not found then raise exception 'assignment_missing';end if;
   update public.orders set status='pending',updated_at=now() where id=j.oid;
   update public.cali29_confirmed_orders set workflow_status='validated' where operational_order_id=j.oid or linked_tourneo_order_id=j.oid;
  else
   if o.expected_total<>j.amount or j.items is distinct from (select jsonb_agg(jsonb_build_object('product',product_id,'name',product_name,'qty',quantity,'unit',unit) order by id) from public.order_items where order_id=j.oid) then raise exception 'order_changed';end if;
   if j.mode='trusted' and j.amount>0 then
    insert into public.collaborator_entries(collaborator_id,action_id,kind,amount_cents,note,created_by)
     values(j.partner,j.id,'supply',j.amount,'Vente sur stock confié #'||o.order_number,auth.uid()) returning id into eid;
    insert into public.collaborator_items(entry_id,product_id,quantity,unit_price_cents)
     select eid,product_id,sum(quantity),round(sum(unit_price*quantity)/sum(quantity),4)
     from public.order_items where order_id=j.oid group by product_id;
   end if;
   update public.collaborator_order_assignments set status='fulfilled',entry_id=eid,fulfilled_at=now() where order_id=j.oid and collaborator_id=j.partner and status='assigned';
   if not found then raise exception 'assignment_missing';end if;
   update public.orders set status='delivered',collected_amount=0,delivered_at=now(),updated_at=now() where id=j.oid;
  end if;
 end if;
 insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
 select j.oid,auth.uid(),'partner_'||p_step,o.status,status,jsonb_build_object('job',j.id,'mode',j.mode,'courier',j.courier) from public.orders where id=j.oid;
end $$;
create function public.partner_board() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare me uuid:=auth.uid(); boss boolean:=public.is_admin();
begin
 if public.is_active_user() is not true then raise exception 'inactive';end if;
 return jsonb_build_object(
 'jobs',(select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'number',o.order_number,'address',o.address,'state',j.state,'mode',j.mode,'amount',j.amount,'items',j.items,'partner',p.full_name,'courier',d.full_name,'mine',j.courier=me) order by j.created_at desc),'[]')
 from public.partner_jobs j join public.orders o on o.id=j.oid join public.profiles p on p.id=j.partner join public.profiles d on d.id=j.courier
 where (boss or j.partner=me or j.courier=me) and j.state in ('assigned','accepted','reported')),
 'stock',(select coalesce(jsonb_agg(jsonb_build_object('partner',s.partner,'name',p.name,'unit',p.unit,'physical',s.physical,'reserved',s.reserved,'available',s.physical-s.reserved) order by p.name),'[]')
 from public.partner_stock s join public.products p on p.id=s.product where boss or s.partner=me));
end $$;
revoke all on function public.partner_guard(),public.partner_board(),public.partner_load(uuid,uuid,uuid,numeric),public.partner_assign(uuid,uuid,text,uuid,uuid),public.partner_step(uuid,text) from public,anon,authenticated;
grant execute on function public.partner_board(),public.partner_load(uuid,uuid,uuid,numeric),public.partner_assign(uuid,uuid,text,uuid,uuid),public.partner_step(uuid,text) to authenticated;
-- Les ventes confiées figurent déjà dans les fournitures. Les ventes personnelles restent hors résultat.
create or replace function public.admin_get_net_profit(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_end date; v_start date; v_result jsonb;
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 if p_days is null or p_days<1 or p_days>366 then raise exception 'invalid_sales_period'; end if;
 -- Sales are recognized at delivery, or at approval of a collaborator supply.
 select max(d) into v_end from (
  select (delivered_at at time zone 'Europe/Paris')::date d from public.orders
   where source_system in ('tourneo','cali29') and status='delivered' and delivered_at is not null
  union all
  select (created_at at time zone 'Europe/Paris')::date from public.collaborator_entries where kind='supply'
  union all
  select (reviewed_at at time zone 'Europe/Paris')::date from public.collaborator_delivery_declarations
   where status='approved' and reviewed_at is not null
 ) dates;
 v_end:=coalesce(v_end,(now() at time zone 'Europe/Paris')::date);
 v_start:=v_end-(p_days-1);
 with days as (select v_start+n as day from generate_series(0,p_days-1) n),
 items as (
  select i.order_id, sum(round(i.quantity*coalesce(s.purchase_cost_per_unit_cents,c.purchase_cost_per_unit_cents)))::bigint cost,
   count(*) filter(where coalesce(s.purchase_cost_per_unit_cents,c.purchase_cost_per_unit_cents) is null) missing
  from public.order_items i left join public.order_item_costs s on s.order_item_id=i.id
  left join public.product_costs c on c.product_id=i.product_id group by i.order_id
 ), regular as (
  select (o.delivered_at at time zone 'Europe/Paris')::date as day,
   sum(coalesce(o.collected_amount,0))::bigint revenue,sum(coalesce(i.cost,0))::bigint cost,
   sum(case when i.order_id is null then 1 else i.missing end)::bigint missing,count(*)::bigint n
  from public.orders o left join items i on i.order_id=o.id
  where not exists(select from public.partner_jobs pj where pj.oid=o.id and pj.state='sold') and o.source_system in ('tourneo','cali29') and o.status='delivered'
   and (o.delivered_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), supplies as (
  select (e.created_at at time zone 'Europe/Paris')::date as day,sum(e.amount_cents)::bigint revenue,
   coalesce(sum(x.cost),0)::bigint cost,
   sum(case when x.entry_id is null then 1 else x.missing end)::bigint missing,count(*)::bigint n
  from public.collaborator_entries e left join lateral (
   select i.entry_id,sum(round(i.quantity*c.purchase_cost_per_unit_cents))::bigint cost,
    count(*) filter(where c.purchase_cost_per_unit_cents is null) missing
   from public.collaborator_items i left join public.product_costs c on c.product_id=i.product_id
   where i.entry_id=e.id group by i.entry_id
  ) x on true where e.kind='supply' and (e.created_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), receipts as (
  select (d.reviewed_at at time zone 'Europe/Paris')::date as day,sum(d.amount_cents)::bigint paid,
   sum(round(coalesce(x.cost,0)*d.amount_cents::numeric/nullif(e.amount_cents,0)))::bigint paid_cost,
   sum(coalesce(x.missing,1))::bigint missing
  from public.collaborator_delivery_declarations d join public.orders o on o.id=d.order_id
  join public.collaborator_requests q on q.id=o.collaborator_request_id
  join public.collaborator_entries e on e.id=q.entry_id and e.kind='supply'
  left join lateral (
   select sum(round(i.quantity*c.purchase_cost_per_unit_cents))::bigint cost,
    count(*) filter(where c.purchase_cost_per_unit_cents is null) missing
   from public.collaborator_items i left join public.product_costs c on c.product_id=i.product_id where i.entry_id=e.id
  ) x on true
  where d.status='approved' and (d.reviewed_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), wages as (
  select d.day,coalesce(sum(
   round(s.salary_per_period_cents::numeric*(d.day-s.anchor_date+1)/30)
   -round(s.salary_per_period_cents::numeric*(d.day-s.anchor_date)/30)
  ),0) cost
  from days d left join public.driver_payroll_settings s on s.anchor_date<=d.day
  group by d.day
 ), expenses as (
  select (created_at at time zone 'Europe/Paris')::date as day,sum(abs(amount))::bigint cost
  from public.cash_entries where entry_type='expense'
   and (created_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), bonuses as (
  select (created_at at time zone 'Europe/Paris')::date as day,sum(amount_cents)::bigint cost
  from public.driver_payroll_entries where entry_type='bonus'
   and (created_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), daily as (
  select d.day,coalesce(r.revenue,0) collected,coalesce(r.cost,0) regular_cost,
   coalesce(p.paid,0) paid,coalesce(p.paid_cost,0) paid_cost,coalesce(p.missing,0) paid_missing,
   coalesce(s.revenue,0) collaborator,coalesce(s.cost,0) collaborator_cost,
   coalesce(r.missing,0)+coalesce(s.missing,0) missing, coalesce(r.missing,0)+coalesce(p.missing,0) real_missing,
   coalesce(r.n,0)+coalesce(s.n,0) sales_count,
   round(w.cost)::bigint wages,coalesce(e.cost,0)+coalesce(b.cost,0) charges
  from days d left join regular r using(day) left join supplies s using(day)
   join wages w using(day) left join receipts p using(day) left join expenses e using(day) left join bonuses b using(day)
 )
 select jsonb_build_object('end_date',v_end,'start_date',v_start,
  'collected_cents',sum(collected),'collaborator_cents',sum(collaborator),
  'cost_cents',sum(regular_cost+collaborator_cost),'salary_cents',sum(wages),
  'collaborator_paid_cents',sum(paid),
  'real_net_cents',case when sum(real_missing)=0 then sum(collected+paid-regular_cost-paid_cost-wages-charges) end,
  'charges_cents',sum(charges),'missing_costs',sum(missing),'sales_count',sum(sales_count),
  'net_cents',case when sum(missing)=0 then sum(collected+collaborator-regular_cost-collaborator_cost-wages-charges) end,
  'days',jsonb_agg(jsonb_build_object('day',day,'collected_cents',collected,'collaborator_cents',collaborator,
   'missing_costs',missing,'net_cents',case when missing=0 then collected+collaborator-regular_cost-collaborator_cost-wages-charges end) order by day)
 ) into v_result from daily;
 return v_result;
end $$;
create or replace function public.admin_get_session_profit(p_previous boolean default false)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 v_start timestamptz; v_end timestamptz; v_closes timestamptz[];
 v_result jsonb; v_salary bigint;
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 select array_agg(x.closed_at order by x.closed_at desc) into v_closes from (
  select distinct reviewed_at as closed_at from public.tour_closures
  where status='approved' and reviewed_at is not null order by reviewed_at desc limit 2
 ) x;
 if p_previous then
  if v_closes[1] is null then return jsonb_build_object('unavailable',true); end if;
  v_end:=v_closes[1]; v_start:=v_closes[2];
 else
  v_start:=v_closes[1]; v_end:=now();
 end if;
 if v_start is null then
  -- The lower boundary is exclusive. Include the first event before any closure.
  select min(t)-interval '1 microsecond' into v_start from (
   select created_at t from public.tours
   union all select delivered_at from public.orders where status='delivered'
   union all select created_at from public.collaborator_entries where kind='supply'
  ) a where t<=v_end;
 end if;
 v_start:=coalesce(v_start,v_end);
 -- Charge each Paris work date once, to the session containing its first approved closure.
 -- An open session carries today's charge only if no closure has occurred today.
 select coalesce(sum(
  round(s.salary_per_period_cents::numeric*(d.day-s.anchor_date+1)/30)
  -round(s.salary_per_period_cents::numeric*(d.day-s.anchor_date)/30)
 ),0)::bigint into v_salary
 from (select ((v_end at time zone 'Europe/Paris')::date - n) as day
       from generate_series(0,least(3660,((v_end at time zone 'Europe/Paris')::date
          -(v_start at time zone 'Europe/Paris')::date))) n) d
 join public.driver_payroll_settings s on s.anchor_date<=d.day
 left join lateral (select min(c.reviewed_at) as first_close from public.tour_closures c
   where c.status='approved' and (c.reviewed_at at time zone 'Europe/Paris')::date=d.day) f on true
 where (f.first_close>v_start and f.first_close<=v_end)
    or (f.first_close is null and d.day>=(v_start at time zone 'Europe/Paris')::date
        and d.day<=(v_end at time zone 'Europe/Paris')::date);
 with item_costs as (
  select i.order_id,sum(round(i.quantity*coalesce(s.purchase_cost_per_unit_cents,c.purchase_cost_per_unit_cents)))::bigint cost,
   count(*) filter(where coalesce(s.purchase_cost_per_unit_cents,c.purchase_cost_per_unit_cents) is null) missing
  from public.order_items i left join public.order_item_costs s on s.order_item_id=i.id
  left join public.product_costs c on c.product_id=i.product_id group by i.order_id
 ), regular as (
  select coalesce(sum(o.collected_amount),0)::bigint revenue,coalesce(sum(i.cost),0)::bigint cost,
   coalesce(sum(case when i.order_id is null then 1 else i.missing end),0)::bigint missing,count(*) n
  from public.orders o left join item_costs i on i.order_id=o.id
  where not exists(select from public.partner_jobs pj where pj.oid=o.id and pj.state='sold') and o.source_system in ('tourneo','cali29') and o.status='delivered' and o.delivered_at>v_start and o.delivered_at<=v_end
 ), supply_costs as (
  select e.id,e.amount_cents,sum(round(i.quantity*c.purchase_cost_per_unit_cents))::bigint cost,
   count(i.product_id) filter(where c.purchase_cost_per_unit_cents is null) missing
  from public.collaborator_entries e left join public.collaborator_items i on i.entry_id=e.id
  left join public.product_costs c on c.product_id=i.product_id
  where e.kind='supply' group by e.id
 ), supplies as (
  select coalesce(sum(e.amount_cents),0)::bigint revenue,coalesce(sum(c.cost),0)::bigint cost,
   coalesce(sum(case when c.id is null then 1 else c.missing end),0)::bigint missing,count(*) n
  from public.collaborator_entries e left join supply_costs c on c.id=e.id
  where e.kind='supply' and e.created_at>v_start and e.created_at<=v_end
 ), receipts as (
  select coalesce(sum(d.amount_cents),0)::bigint paid,
   coalesce(sum(round(coalesce(c.cost,0)*d.amount_cents::numeric/nullif(c.amount_cents,0))),0)::bigint cost,
   coalesce(sum(coalesce(c.missing,1)),0)::bigint missing
  from public.collaborator_delivery_declarations d join public.orders o on o.id=d.order_id
  join public.collaborator_requests q on q.id=o.collaborator_request_id
  left join supply_costs c on c.id=q.entry_id
  where d.status='approved' and d.reviewed_at>v_start and d.reviewed_at<=v_end
 ), charges as (
  select (select coalesce(sum(abs(amount)),0) from public.cash_entries where entry_type='expense' and created_at>v_start and created_at<=v_end)
   +(select coalesce(sum(amount_cents),0) from public.driver_payroll_entries where entry_type='bonus' and created_at>v_start and created_at<=v_end) cost
 )
 select jsonb_build_object('start_at',v_start,'end_at',v_end,'collected_cents',r.revenue,
  'collaborator_cents',s.revenue,'collaborator_paid_cents',p.paid,'cost_cents',r.cost+s.cost,
  'salary_cents',v_salary,'charges_cents',c.cost,'missing_costs',r.missing+s.missing,
  'net_cents',case when r.missing+s.missing=0 then r.revenue+s.revenue-r.cost-s.cost-v_salary-c.cost end,
  'real_net_cents',case when r.missing+p.missing=0 then r.revenue+p.paid-r.cost-p.cost-v_salary-c.cost end
 ) into v_result from regular r cross join supplies s cross join receipts p cross join charges c;
 return v_result;
end $$;
create or replace function public.admin_get_date_profit(p_date date,p_days integer default 1)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_end date; v_start date; v_result jsonb;
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 if p_days is null or p_days<1 or p_days>366 then raise exception 'invalid_sales_period'; end if;
 if p_date is null then raise exception 'date_required'; end if;
 v_end:=p_date;
 v_start:=v_end-(p_days-1);
 with days as (select v_start+n as day from generate_series(0,p_days-1) n),
 items as (
  select i.order_id, sum(round(i.quantity*coalesce(s.purchase_cost_per_unit_cents,c.purchase_cost_per_unit_cents)))::bigint cost,
   count(*) filter(where coalesce(s.purchase_cost_per_unit_cents,c.purchase_cost_per_unit_cents) is null) missing
  from public.order_items i left join public.order_item_costs s on s.order_item_id=i.id
  left join public.product_costs c on c.product_id=i.product_id group by i.order_id
 ), regular as (
  select (o.delivered_at at time zone 'Europe/Paris')::date as day,
   sum(coalesce(o.collected_amount,0))::bigint revenue,sum(coalesce(i.cost,0))::bigint cost,
   sum(case when i.order_id is null then 1 else i.missing end)::bigint missing,count(*)::bigint n
  from public.orders o left join items i on i.order_id=o.id
  where not exists(select from public.partner_jobs pj where pj.oid=o.id and pj.state='sold') and o.source_system in ('tourneo','cali29') and o.status='delivered'
   and (o.delivered_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), supplies as (
  select (e.created_at at time zone 'Europe/Paris')::date as day,sum(e.amount_cents)::bigint revenue,
   coalesce(sum(x.cost),0)::bigint cost,
   sum(case when x.entry_id is null then 1 else x.missing end)::bigint missing,count(*)::bigint n
  from public.collaborator_entries e left join lateral (
   select i.entry_id,sum(round(i.quantity*c.purchase_cost_per_unit_cents))::bigint cost,
    count(*) filter(where c.purchase_cost_per_unit_cents is null) missing
   from public.collaborator_items i left join public.product_costs c on c.product_id=i.product_id
   where i.entry_id=e.id group by i.entry_id
  ) x on true where e.kind='supply' and (e.created_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), receipts as (
  select (d.reviewed_at at time zone 'Europe/Paris')::date as day,sum(d.amount_cents)::bigint paid,
   sum(round(coalesce(x.cost,0)*d.amount_cents::numeric/nullif(e.amount_cents,0)))::bigint paid_cost,
   sum(coalesce(x.missing,1))::bigint missing
  from public.collaborator_delivery_declarations d join public.orders o on o.id=d.order_id
  join public.collaborator_requests q on q.id=o.collaborator_request_id
  join public.collaborator_entries e on e.id=q.entry_id and e.kind='supply'
  left join lateral (
   select sum(round(i.quantity*c.purchase_cost_per_unit_cents))::bigint cost,
    count(*) filter(where c.purchase_cost_per_unit_cents is null) missing
   from public.collaborator_items i left join public.product_costs c on c.product_id=i.product_id where i.entry_id=e.id
  ) x on true
  where d.status='approved' and (d.reviewed_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), wages as (
  select d.day,coalesce(sum(
   round(s.salary_per_period_cents::numeric*(d.day-s.anchor_date+1)/30)
   -round(s.salary_per_period_cents::numeric*(d.day-s.anchor_date)/30)
  ),0) cost
  from days d left join public.driver_payroll_settings s on s.anchor_date<=d.day
  group by d.day
 ), expenses as (
  select (created_at at time zone 'Europe/Paris')::date as day,sum(abs(amount))::bigint cost
  from public.cash_entries where entry_type='expense'
   and (created_at at time zone 'Europe/Paris')::date between v_start and v_end group by 1
 ), bonuses as (
  select coalesce(profit_effective_date,(created_at at time zone 'Europe/Paris')::date) as day,sum(amount_cents)::bigint cost
  from public.driver_payroll_entries where entry_type='bonus'
   and coalesce(profit_effective_date,(created_at at time zone 'Europe/Paris')::date) between v_start and v_end group by 1
 ), daily as (
  select d.day,coalesce(r.revenue,0) collected,coalesce(r.cost,0) regular_cost,
   coalesce(p.paid,0) paid,coalesce(p.paid_cost,0) paid_cost,coalesce(p.missing,0) paid_missing,
   coalesce(s.revenue,0) collaborator,coalesce(s.cost,0) collaborator_cost,
   coalesce(r.missing,0)+coalesce(s.missing,0) missing, coalesce(r.missing,0)+coalesce(p.missing,0) real_missing,
   coalesce(r.n,0)+coalesce(s.n,0) sales_count,
   round(w.cost)::bigint wages,coalesce(e.cost,0)+coalesce(b.cost,0) charges
  from days d left join regular r using(day) left join supplies s using(day)
   join wages w using(day) left join receipts p using(day) left join expenses e using(day) left join bonuses b using(day)
 )
 select jsonb_build_object('end_date',v_end,'start_date',v_start,
  'collected_cents',sum(collected),'collaborator_cents',sum(collaborator),
  'cost_cents',sum(regular_cost+collaborator_cost),'salary_cents',sum(wages),
  'collaborator_paid_cents',sum(paid),
  'real_net_cents',case when sum(real_missing)=0 then sum(collected+paid-regular_cost-paid_cost-wages-charges) end,
  'charges_cents',sum(charges),'missing_costs',sum(missing),'sales_count',sum(sales_count),
  'net_cents',case when sum(missing)=0 then sum(collected+collaborator-regular_cost-collaborator_cost-wages-charges) end,
  'days',jsonb_agg(jsonb_build_object('day',day,'collected_cents',collected,'collaborator_cents',collaborator,
   'missing_costs',missing,'net_cents',case when missing=0 then collected+collaborator-regular_cost-collaborator_cost-wages-charges end) order by day)
 ) into v_result from daily;
 return v_result;
end $$;
notify pgrst,'reload schema';
commit;
