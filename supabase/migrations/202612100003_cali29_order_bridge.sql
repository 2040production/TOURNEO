-- Import idempotent des commandes Cali 29 dans TOURNEO.
alter table public.orders
  add column if not exists source_system text not null default 'tourneo',
  add column if not exists external_reference text;
do $$ begin
  alter table public.orders add constraint orders_source_system_check
    check (source_system in ('tourneo','cali29'));
exception when duplicate_object then null; end $$;
create unique index if not exists orders_external_reference_uidx
  on public.orders(source_system, external_reference) where external_reference is not null;

create or replace function public.receive_cali29_order(p_order jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_item jsonb; v_address text; v_instructions text; v_items jsonb;
begin
  if jsonb_typeof(p_order) is distinct from 'object'
    or nullif(p_order->>'reference','') is null
    or jsonb_typeof(p_order->'items') is distinct from 'array'
    or jsonb_array_length(p_order->'items') = 0 then
    raise exception 'invalid_cali29_order' using errcode='22023';
  end if;
  v_address := concat_ws(' ', nullif(trim(p_order->'delivery'->>'adresse'),''),
    nullif(trim(p_order->'delivery'->>'codePostal'),''),
    nullif(trim(p_order->'delivery'->>'ville'),''));
  if v_address = '' then raise exception 'delivery_address_required' using errcode='22023'; end if;
  v_instructions := concat_ws(E'\n',
    'Commande CALI29 · ' || coalesce(nullif(p_order->>'customer_name',''),'Client'),
    nullif(trim(p_order->>'customer_phone'),''),
    nullif(trim(p_order->'delivery'->>'instructions'),''));
  select id into v_id from public.orders where source_system='cali29'
    and external_reference=p_order->>'reference';
  if v_id is not null then return jsonb_build_object('id',v_id,'duplicate',true); end if;
  insert into public.orders(customer_name,address,instructions,expected_total,source_system,external_reference)
  values('Commande CALI29',v_address,v_instructions,
    round((p_order->>'total')::numeric * 100)::bigint,'cali29',p_order->>'reference') returning id into v_id;
  for v_item in select value from jsonb_array_elements(p_order->'items') loop
    if nullif(v_item->>'name','') is null or (v_item->>'quantity')::numeric <= 0
      or (v_item->>'unit_price')::numeric < 0 then raise exception 'invalid_cali29_item' using errcode='22023'; end if;
    insert into public.order_items(order_id,product_id,product_name,unit,quantity,unit_price)
    values(v_id,null,v_item->>'name',coalesce(nullif(v_item->>'unit',''),'unité'),
      (v_item->>'quantity')::numeric,round((v_item->>'unit_price')::numeric * 100)::bigint);
  end loop;
  insert into public.order_events(order_id,action,new_status,details)
  values(v_id,'created','pending',jsonb_build_object('source','cali29','external_reference',p_order->>'reference'));
  return jsonb_build_object('id',v_id,'duplicate',false);
end; $$;
revoke all on function public.receive_cali29_order(jsonb) from public, anon, authenticated;
grant execute on function public.receive_cali29_order(jsonb) to service_role;
