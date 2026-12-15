begin;
create table public.internal_chat_reads (
  chat_id uuid not null references public.internal_chats(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key(chat_id,user_id)
);
alter table public.internal_chat_reads enable row level security;
revoke all on public.internal_chat_reads from public,anon,authenticated;
create function public.internal_chat_unread_count() returns bigint
language sql stable security definer set search_path='' as $$
  select count(*) from public.internal_chat_messages m
  join public.internal_chats c on c.id=m.chat_id
  left join public.internal_chat_reads r on r.chat_id=c.id and r.user_id=(select auth.uid())
  where (select public.is_active_user()) and (select auth.uid()) in (c.participant_a,c.participant_b)
    and (c.status='open' or c.closed_at>now()-interval '90 days')
    and m.sender_id<>(select auth.uid()) and m.created_at>coalesce(r.read_at,'-infinity'::timestamptz);
$$;
create function public.mark_internal_chat_read(p_chat uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not (select public.is_active_user()) or not exists(select 1 from public.internal_chats c
    where c.id=p_chat and (select auth.uid()) in (c.participant_a,c.participant_b)
      and (c.status='open' or c.closed_at>now()-interval '90 days')) then
    raise exception 'chat_unavailable' using errcode='42501';
  end if;
  insert into public.internal_chat_reads(chat_id,user_id,read_at) values(p_chat,(select auth.uid()),now())
  on conflict(chat_id,user_id) do update set read_at=excluded.read_at;
end $$;
revoke all on function public.internal_chat_unread_count(),public.mark_internal_chat_read(uuid) from public,anon;
grant execute on function public.internal_chat_unread_count(),public.mark_internal_chat_read(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
