begin;
create function public.admin_get_net_profit(p_days integer default 30)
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
  where o.source_system in ('tourneo','cali29') and o.status='delivered'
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
revoke all on function public.admin_get_net_profit(integer) from public,anon;
grant execute on function public.admin_get_net_profit(integer) to authenticated;
notify pgrst,'reload schema';
commit;
