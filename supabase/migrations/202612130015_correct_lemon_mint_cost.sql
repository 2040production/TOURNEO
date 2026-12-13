begin;
update public.product_costs pc
set purchase_cost_per_unit_cents=420,updated_by=null,updated_at=now()
from public.products p
where p.id=pc.product_id and lower(p.name)='lemon mint 180-390u (golden farms)' and upper(p.unit)='G';
update public.order_item_costs oic
set purchase_cost_per_unit_cents=420
from public.order_items oi join public.products p on p.id=oi.product_id
where oi.id=oic.order_item_id
  and lower(p.name)='lemon mint 180-390u (golden farms)' and upper(p.unit)='G';
do $$ begin
  if not exists (
    select 1 from public.products p join public.product_costs pc on pc.product_id=p.id
    where lower(p.name)='lemon mint 180-390u (golden farms)' and upper(p.unit)='G'
      and pc.purchase_cost_per_unit_cents=420
  ) then raise exception 'lemon_mint_cost_not_saved'; end if;
end $$;
notify pgrst,'reload schema';
commit;
