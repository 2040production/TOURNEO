begin;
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
  select min(t) into v_start from (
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
  where o.source_system in ('tourneo','cali29') and o.status='delivered' and o.delivered_at>v_start and o.delivered_at<=v_end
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
revoke all on function public.admin_get_session_profit(boolean) from public,anon;
grant execute on function public.admin_get_session_profit(boolean) to authenticated;
notify pgrst,'reload schema';
commit;
