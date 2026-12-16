begin;
create table public.collaborator_order_chat_reads (
 order_id uuid not null references public.orders(id) on delete cascade,
 user_id uuid not null references public.profiles(id) on delete cascade,
 read_at timestamptz not null default now(), primary key(order_id,user_id)
);
alter table public.collaborator_order_chat_reads enable row level security;
revoke all on public.collaborator_order_chat_reads from public,anon,authenticated;
create function public.mark_collaborator_order_chat_read(p_order uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.collaborator_order_chat_access(p_order) then raise exception 'chat_unavailable' using errcode='42501'; end if;
 insert into public.collaborator_order_chat_reads(order_id,user_id) values(p_order,(select auth.uid()))
 on conflict(order_id,user_id) do update set read_at=excluded.read_at;
end $$;
create function public.driver_collaborator_chat_notifications() returns table(message_id uuid,order_id uuid,body text,created_at timestamptz)
language sql stable security definer set search_path='' as $$
 select m.id,m.order_id,m.body,m.created_at from public.collaborator_order_messages m
 join public.orders o on o.id=m.order_id
 left join public.collaborator_order_chat_reads r on r.order_id=o.id and r.user_id=(select auth.uid())
 where o.assigned_driver_id=(select auth.uid()) and (select public.is_active_user())
 and m.sender_id<>(select auth.uid()) and m.created_at>coalesce(r.read_at,'-infinity'::timestamptz)
 and public.collaborator_order_chat_access(o.id)
 order by m.created_at desc limit 200;
$$;
revoke all on function public.mark_collaborator_order_chat_read(uuid),public.driver_collaborator_chat_notifications() from public,anon;
grant execute on function public.mark_collaborator_order_chat_read(uuid),public.driver_collaborator_chat_notifications() to authenticated;
notify pgrst,'reload schema';
commit;
