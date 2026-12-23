begin;
do $fix$
declare s text; part text;
begin
 select pg_get_functiondef('public.admin_reconcile_cali29_delivered_stock()'::regprocedure) into s;
 part:=substring(s from 'select coalesce\(sum\(sm.quantity\),0\) into v_open_reserved from public.stock_movements sm[^;]+;');
 if part is null or strpos(s,'order by created_at loop')=0 then raise exception 'Unexpected reconciliation function';end if;
 -- Lock open orders before reading their ledger. A transfer can have two entries at the same instant.
 s:=overlay(s placing $a$select greatest(0,coalesce(sum(case when sm.movement_type='reservation' then sm.quantity else -sm.quantity end),0))
       into v_open_reserved from public.stock_movements sm
       where sm.order_id=v_order.id and sm.product_id=v_item.product_id and sm.driver_id=v_order.assigned_driver_id
       and sm.movement_type in ('reservation','release','sale');$a$
       from strpos(s,part) for length(part));
 s:=replace(s,'order by created_at loop','order by created_at,id for update loop');
 execute s;
end $fix$;
commit;
