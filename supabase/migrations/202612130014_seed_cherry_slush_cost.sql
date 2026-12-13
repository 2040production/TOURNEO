begin;
insert into public.product_costs(product_id,purchase_cost_per_unit_cents,updated_by,updated_at)
select p.id,200,null,now()
from public.products p
where lower(p.name)='cherry slush' and upper(p.unit)='G'
on conflict (product_id) do update set purchase_cost_per_unit_cents=excluded.purchase_cost_per_unit_cents,
  updated_by=null,updated_at=now();
do $$ begin
  if not exists (
    select 1 from public.products p join public.product_costs pc on pc.product_id=p.id
    where lower(p.name)='cherry slush' and upper(p.unit)='G' and pc.purchase_cost_per_unit_cents=200
  ) then raise exception 'cherry_slush_product_missing_or_cost_not_saved'; end if;
end $$;
notify pgrst,'reload schema';
commit;
