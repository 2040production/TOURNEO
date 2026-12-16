begin;
create table public.chat_first_reads (
 kind text not null check(kind in ('internal','collaborator')),
 message_id uuid not null,
 reader_id uuid not null references public.profiles(id) on delete cascade,
 read_at timestamptz not null,
 primary key(kind,message_id,reader_id)
);
alter table public.chat_first_reads enable row level security;
revoke all on public.chat_first_reads from public,anon,authenticated;
create function public.capture_internal_first_read() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.chat_first_reads(kind,message_id,reader_id,read_at)
 select 'internal',m.id,new.user_id,new.read_at from public.internal_chat_messages m
 where m.chat_id=new.chat_id and m.sender_id<>new.user_id and m.created_at<=new.read_at
 on conflict do nothing;
 return new;
end $$;
create function public.capture_collaborator_first_read() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.chat_first_reads(kind,message_id,reader_id,read_at)
 select 'collaborator',m.id,new.user_id,new.read_at from public.collaborator_order_messages m
 where m.order_id=new.order_id and m.sender_id<>new.user_id and m.created_at<=new.read_at
 on conflict do nothing;
 return new;
end $$;
create trigger capture_internal_first_read after insert or update on public.internal_chat_reads
 for each row execute function public.capture_internal_first_read();
create trigger capture_collaborator_first_read after insert or update on public.collaborator_order_chat_reads
 for each row execute function public.capture_collaborator_first_read();
create or replace function public.chat_message_receipts(p_kind text,p_ids uuid[])
returns table(message_id uuid,read_at timestamptz,reader_name text)
language sql stable security definer set search_path='' as $$
 select m.id,r.read_at,p.full_name from public.internal_chat_messages m
 join public.internal_chats c on c.id=m.chat_id
 join public.chat_first_reads r on r.kind='internal' and r.message_id=m.id
 join public.profiles p on p.id=r.reader_id
 where p_kind='internal' and m.id=any(p_ids) and m.sender_id=(select auth.uid())
 and (select auth.uid()) in (c.participant_a,c.participant_b) and (select public.is_active_user())
 union all
 select m.id,r.read_at,p.full_name from public.collaborator_order_messages m
 join public.chat_first_reads r on r.kind='collaborator' and r.message_id=m.id
 join public.profiles p on p.id=r.reader_id
 where p_kind='collaborator' and m.id=any(p_ids) and m.sender_id=(select auth.uid())
 and public.collaborator_order_chat_access(m.order_id)
 order by 2 asc;
$$;
revoke all on function public.capture_internal_first_read(),public.capture_collaborator_first_read(),public.chat_message_receipts(text,uuid[]) from public,anon;
grant execute on function public.chat_message_receipts(text,uuid[]) to authenticated;
notify pgrst,'reload schema';
commit;
