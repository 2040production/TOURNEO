-- Inclut les livraisons synchronisées depuis CALI29 dans le résumé des ventes TOURNEO.
begin;

create or replace function public.admin_get_sales_summary(p_days integer default 30)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Europe/Paris')::date;
  v_start date;
  v_summary jsonb;
begin
  if not (select public.is_admin()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if p_days is null or p_days < 1 or p_days > 366 then
    raise exception 'invalid_sales_period' using errcode='22023';
  end if;

  v_start := v_today - (p_days - 1);

  with days as (
    select gs.day::date as day
    from generate_series(v_start::timestamp, v_today::timestamp, interval '1 day') as gs(day)
  ), sales as (
    select
      (o.delivered_at at time zone 'Europe/Paris')::date as sale_day,
      coalesce(sum(o.collected_amount),0)::bigint as amount_cents,
      count(*)::bigint as deliveries_count
    from public.orders o
    where o.source_system in ('tourneo','cali29')
      and o.status='delivered'
      and o.delivered_at is not null
      and o.delivered_at >= (v_start::timestamp at time zone 'Europe/Paris')
      and o.delivered_at < ((v_today + 1)::timestamp at time zone 'Europe/Paris')
    group by (o.delivered_at at time zone 'Europe/Paris')::date
  )
  select jsonb_build_object(
    'total_cents', coalesce((select sum(s.amount_cents)::bigint from sales s),0),
    'deliveries_count', coalesce((select sum(s.deliveries_count)::bigint from sales s),0),
    'days', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day',to_char(d.day,'YYYY-MM-DD'),
        'amount_cents',coalesce(s.amount_cents,0),
        'deliveries_count',coalesce(s.deliveries_count,0)
      ) order by d.day)
      from days d left join sales s on s.sale_day=d.day
    ),'[]'::jsonb)
  ) into v_summary;

  return v_summary;
end;
$$;

revoke all on function public.admin_get_sales_summary(integer) from public,anon;
grant execute on function public.admin_get_sales_summary(integer) to authenticated;
notify pgrst,'reload schema';
commit;
