begin;
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check(role in ('admin','driver','collaborator'));
alter table public.stock_movements drop constraint if exists stock_movements_movement_type_check;
alter table public.stock_movements add constraint stock_movements_movement_type_check check
  (movement_type in ('replenishment','reservation','release','sale','return','adjustment','collaborator_supply'));

create table public.collaborator_entries (
  id uuid primary key default gen_random_uuid(),
  collaborator_id uuid not null references public.profiles(id),
  action_id uuid not null unique,
  kind text not null check(kind in ('opening','supply','payment','adjustment')),
  amount_cents bigint not null check(amount_cents<>0),
  note text not null,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create unique index collaborator_one_opening on public.collaborator_entries(collaborator_id) where kind='opening';
create index on public.collaborator_entries(collaborator_id,created_at desc);
create table public.collaborator_items (
  entry_id uuid not null references public.collaborator_entries(id),
  product_id uuid not null references public.products(id),
  quantity numeric(12,3) not null check(quantity>0),
  unit_price_cents numeric(16,4) not null check(unit_price_cents>=0),
  primary key(entry_id,product_id)
);
create table public.collaborator_notes (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  body text not null default '' check(length(body)<=20000),
  updated_at timestamptz not null default now()
);
alter table public.collaborator_entries enable row level security;
alter table public.collaborator_items enable row level security;
alter table public.collaborator_notes enable row level security;
revoke all on public.collaborator_entries,public.collaborator_items,public.collaborator_notes from public,anon,authenticated;
grant select on public.collaborator_entries,public.collaborator_items to authenticated;
grant select,insert,update on public.collaborator_notes to authenticated;
create policy collaborator_entries_read on public.collaborator_entries for select to authenticated
  using ((select public.is_admin()) or (collaborator_id=(select auth.uid()) and (select public.is_active_user())));
create policy collaborator_items_read on public.collaborator_items for select to authenticated
  using (exists(select 1 from public.collaborator_entries e where e.id=entry_id));
create policy collaborator_notes_own on public.collaborator_notes for all to authenticated
  using (user_id=(select auth.uid()) and (select public.is_active_user()))
  with check (user_id=(select auth.uid()) and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.active and p.role='collaborator'));

create function public.admin_record_collaborator_entry(
  p_collaborator uuid,p_kind text,p_amount_cents bigint,p_items jsonb,p_note text,p_action uuid
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_id uuid; v_item jsonb; v_product uuid; v_qty numeric; v_price numeric;
  v_total bigint:=0; v_balance bigint; v_stock numeric; v_seen uuid[]:='{}';
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_action is null or nullif(btrim(p_note),'') is null then raise exception 'action_and_note_required'; end if;
  perform 1 from public.profiles where id=p_collaborator and role='collaborator' and active for update;
  if not found then raise exception 'collaborator_not_found'; end if;
  select id into v_id from public.collaborator_entries where action_id=p_action and collaborator_id=p_collaborator;
  if found then return v_id; end if;
  if p_kind not in ('opening','supply','payment','adjustment') or p_kind is null then raise exception 'invalid_kind'; end if;
  if p_kind='supply' then
    if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'items_required'; end if;
    for v_item in select value from jsonb_array_elements(p_items) order by value->>'product_id' loop
      v_product:=(v_item->>'product_id')::uuid; v_qty:=(v_item->>'quantity')::numeric; v_price:=(v_item->>'unit_price_cents')::numeric;
      if v_product is null or v_qty is null or v_qty<=0 or v_qty<>round(v_qty,3) or v_price is null or v_price<0 or v_product=any(v_seen) then raise exception 'invalid_item'; end if;
      v_seen:=array_append(v_seen,v_product);
      select quantity_on_hand-quantity_reserved into v_stock from public.stock_balances
        where location='central' and product_id=v_product for update;
      if not found or v_stock<v_qty then raise exception 'insufficient_central_stock'; end if;
      v_total:=v_total+round(v_qty*v_price)::bigint;
    end loop;
  else
    if p_items is not null and p_items<>'[]'::jsonb then raise exception 'unexpected_items'; end if;
    v_total:=p_amount_cents;
    if v_total is null or v_total=0 or (p_kind in ('opening','payment') and v_total<0) then raise exception 'invalid_amount'; end if;
    if p_kind='payment' then v_total:=-v_total; end if;
  end if;
  if v_total=0 then raise exception 'invalid_amount'; end if;
  select coalesce(sum(amount_cents),0) into v_balance from public.collaborator_entries where collaborator_id=p_collaborator;
  if v_balance+v_total<0 then raise exception 'payment_exceeds_balance'; end if;
  insert into public.collaborator_entries(collaborator_id,action_id,kind,amount_cents,note,created_by)
    values(p_collaborator,p_action,p_kind,v_total,btrim(p_note),(select auth.uid())) returning id into v_id;
  if p_kind='supply' then
    for v_item in select value from jsonb_array_elements(p_items) loop
      v_product:=(v_item->>'product_id')::uuid; v_qty:=(v_item->>'quantity')::numeric; v_price:=(v_item->>'unit_price_cents')::numeric;
      update public.stock_balances set quantity_on_hand=quantity_on_hand-v_qty,updated_at=now() where location='central' and product_id=v_product;
      insert into public.collaborator_items values(v_id,v_product,v_qty,v_price);
      insert into public.stock_movements(product_id,movement_type,quantity,note,created_by)
        values(v_product,'collaborator_supply',v_qty,'Sortie vers collaborateur '||p_collaborator::text||' · '||p_note,(select auth.uid()));
    end loop;
  end if;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,new_data)
    values((select auth.uid()),'collaborator_entry','collaborator',p_collaborator::text,jsonb_build_object('entry_id',v_id,'amount_cents',v_total,'kind',p_kind));
  return v_id;
end; $$;
revoke all on function public.admin_record_collaborator_entry(uuid,text,bigint,jsonb,text,uuid) from public,anon;
grant execute on function public.admin_record_collaborator_entry(uuid,text,bigint,jsonb,text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
