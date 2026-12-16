begin;
create table public.collaborator_order_messages (
 id uuid primary key default gen_random_uuid(),
 order_id uuid not null references public.orders(id) on delete cascade,
 sender_id uuid not null references public.profiles(id),
 body text not null check(length(btrim(body)) between 1 and 500),
 created_at timestamptz not null default now()
);
create index on public.collaborator_order_messages(order_id,created_at);
alter table public.collaborator_order_messages enable row level security;
revoke all on public.collaborator_order_messages from public,anon,authenticated;
create function public.collaborator_order_chat_access(p_order uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select (select public.is_active_user()) and exists(
  select 1 from public.orders o join public.collaborator_requests r on r.id=o.collaborator_request_id
  where o.id=p_order and o.source_system='collaborator' and
   ((select auth.uid()) in (r.collaborator_id,o.assigned_driver_id) or (select public.is_admin()))
   and o.status in ('assigned','in_delivery','delivered')
   and (o.status<>'delivered' or o.delivered_at>now()-interval '90 days')
 );
$$;
create function public.read_collaborator_order_chat(p_order uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if not public.collaborator_order_chat_access(p_order) then raise exception 'chat_unavailable' using errcode='42501'; end if;
 select jsonb_build_object('open',o.status in ('assigned','in_delivery'),'messages',
  coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at,m.id) from
   (select x.id,x.sender_id,p.full_name as sender_name,x.body,x.created_at from public.collaborator_order_messages x
    join public.profiles p on p.id=x.sender_id where x.order_id=p_order order by x.created_at desc,x.id desc limit 200) m),'[]'::jsonb))
 into result from public.orders o where o.id=p_order;
 return result;
end $$;
create function public.send_collaborator_order_message(p_order uuid,p_body text) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
 if not public.collaborator_order_chat_access(p_order) or not exists(select 1 from public.orders where id=p_order and status in ('assigned','in_delivery'))
 then raise exception 'chat_closed' using errcode='42501'; end if;
 if p_body is null or length(btrim(p_body)) not between 1 and 500 then raise exception 'invalid_message'; end if;
 insert into public.collaborator_order_messages(order_id,sender_id,body) values(p_order,(select auth.uid()),btrim(p_body)) returning id into v_id;
 return v_id;
end $$;
create function public.collaborator_order_notifications()
returns table(notice_id text,title text,body text,occurred_at timestamptz,request_id uuid,order_id uuid)
language sql stable security definer set search_path='' as $$
 select * from (
  select 'request:'||r.id||':'||r.status,'Commande collaborateur',
   case r.status when 'approved' then 'Commande validée' when 'rejected' then 'Commande refusée' end,
   coalesce(r.reviewed_at,r.created_at) as occurred_at,r.id,o.id
  from public.collaborator_requests r left join public.orders o on o.collaborator_request_id=r.id
  where r.collaborator_id=(select auth.uid()) and (select public.is_active_user()) and r.status in ('approved','rejected')
  union all
  select 'event:'||e.id,'Suivi de commande',
   case e.new_status when 'assigned' then 'Livreur affecté' when 'in_delivery' then 'En livraison' when 'delivered' then 'Livrée' end,
   e.created_at,r.id,o.id
  from public.order_events e join public.orders o on o.id=e.order_id
   join public.collaborator_requests r on r.id=o.collaborator_request_id
  where r.collaborator_id=(select auth.uid()) and (select public.is_active_user())
   and e.new_status in ('assigned','in_delivery','delivered') and e.new_status is distinct from e.old_status
  union all
  select 'message:'||m.id,'Message de la livraison',left(m.body,100),m.created_at,r.id,o.id
  from public.collaborator_order_messages m join public.orders o on o.id=m.order_id
   join public.collaborator_requests r on r.id=o.collaborator_request_id
  where r.collaborator_id=(select auth.uid()) and m.sender_id<>(select auth.uid()) and (select public.is_active_user())
 ) n order by occurred_at desc limit 100;
$$;
revoke all on function public.collaborator_order_chat_access(uuid),public.read_collaborator_order_chat(uuid),
 public.send_collaborator_order_message(uuid,text),public.collaborator_order_notifications() from public,anon;
grant execute on function public.read_collaborator_order_chat(uuid),public.send_collaborator_order_message(uuid,text),
 public.collaborator_order_notifications() to authenticated;
notify pgrst,'reload schema';
commit;
