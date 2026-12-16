begin;
create policy collaborator_hold_read on public.order_holds for select to authenticated using (
 (select public.is_active_user()) and exists(select 1 from public.orders o
 join public.collaborator_requests r on r.id=o.collaborator_request_id
 where o.id=order_holds.order_id and r.collaborator_id=(select auth.uid())));
create policy collaborator_hold_photo_read on storage.objects for select to authenticated using (
 bucket_id='order-hold-photos' and exists(select 1 from public.order_holds h
 join public.orders o on o.id=h.order_id
 join public.collaborator_requests r on r.id=o.collaborator_request_id
 where h.reference=(storage.foldername(name))[1] and r.collaborator_id=(select auth.uid())
 and (select public.is_active_user())));
create function public.collaborator_hold_notifications()
returns table(notice_id text,title text,body text,occurred_at timestamptz)
language sql stable security definer set search_path='' as $$
 select 'hold:'||h.reference||':'||h.updated_at,'Commande '||o.order_number,
 case when h.active then 'Commande mise en attente' else 'Commande reprise' end||
 case when h.reason<>'' then ' · '||h.reason else '' end,h.updated_at
 from public.order_holds h join public.orders o on o.id=h.order_id
 join public.collaborator_requests r on r.id=o.collaborator_request_id
 where r.collaborator_id=(select auth.uid()) and (select public.is_active_user())
 order by h.updated_at desc limit 100;
$$;
revoke all on function public.collaborator_hold_notifications() from public,anon;
grant execute on function public.collaborator_hold_notifications() to authenticated;
notify pgrst,'reload schema';
commit;
