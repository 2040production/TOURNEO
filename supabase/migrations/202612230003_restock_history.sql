begin;
create table public.restock_reversals(
 movement uuid primary key references public.stock_movements(id),
 actor uuid not null, created_at timestamptz not null default now());
alter table public.restock_reversals enable row level security;
revoke all on public.restock_reversals from public,anon,authenticated;

create function public.admin_restock_history(p_driver uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if public.is_admin() is not true then raise exception 'admin_required';end if;
 return (select coalesce(jsonb_agg(jsonb_build_object(
 'id',m.id,'product',m.product_id,'name',p.name,'unit',p.unit,'qty',m.quantity,
 'kind',m.movement_type,'note',m.note,'at',m.created_at,'order',o.order_number,
 'reversed',r.movement is not null) order by m.created_at desc,m.id),'[]'::jsonb)
 from public.stock_movements m join public.products p on p.id=m.product_id
 left join public.orders o on o.id=m.order_id
 left join public.restock_reversals r on r.movement=m.id
 where m.driver_id=p_driver);
end $$;

create function public.admin_reverse_restock(p_driver uuid,p_movement uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare m public.stock_movements%rowtype;
begin
 if public.is_admin() is not true then raise exception 'admin_required';end if;
 select * into strict m from public.stock_movements where id=p_movement and driver_id=p_driver and movement_type='replenishment' for update;
 if coalesce(trim(p_reason),'')='' or length(p_reason)>120 then raise exception 'invalid_reason';end if;
 if exists(select from public.stock_movements where movement_type='return' and driver_id=m.driver_id and product_id=m.product_id and note like '%'||m.id::text||'%') then raise exception 'already_reversed'; end if;
 insert into public.restock_reversals(movement,actor) values(m.id,auth.uid());
 perform public.return_driver_stock(m.driver_id,m.product_id,m.quantity,'Annulation du réassort '||m.id::text||' · '||trim(p_reason));
end $$;
revoke all on function public.admin_restock_history(uuid),public.admin_reverse_restock(uuid,uuid,text) from public,anon;
grant execute on function public.admin_restock_history(uuid),public.admin_reverse_restock(uuid,uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
