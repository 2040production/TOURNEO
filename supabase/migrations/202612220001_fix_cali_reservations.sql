begin;
do $fix$
declare s text; original text; part text; driver text;
begin
 select pg_get_functiondef('public.admin_remove_order_from_tour(uuid)'::regprocedure) into s;
 original:=s;
 s:=replace(s,$a$if v_order.source_system = 'tourneo' then$a$,$a$if v_order.source_system in ('tourneo','cali29') then$a$);
 if s=original then raise exception 'Unexpected removal function';end if;
 execute s;

 -- Same-transaction release and reservation have the same now(). Sum movements per driver.
 select pg_get_functiondef('public.assign_cali29_order_to_tour(uuid,uuid)'::regprocedure) into s;
 foreach driver in array array['v_existing.assigned_driver_id','v_tour.driver_id'] loop
  part:=substring(s from 'select coalesce\(sum\(sm.quantity\),0\) into v_open_reserved from public.stock_movements sm[^;]+;');
  if part is null then raise exception 'Unexpected reservation function';end if;
  s:=overlay(s placing format($a$select coalesce(sum(case when sm.movement_type='reservation' then sm.quantity else -sm.quantity end),0)
       into v_open_reserved from public.stock_movements sm
       where sm.order_id=v_order_id and sm.product_id=v_item.product_id and sm.driver_id=%s
       and sm.movement_type in ('reservation','release','sale');
       if v_open_reserved<0 or v_open_reserved>v_item.quantity then raise exception 'reservation_state_invalid';end if;$a$,driver)
       from strpos(s,part) for length(part));
 end loop;
 execute s;
end $fix$;
commit;
