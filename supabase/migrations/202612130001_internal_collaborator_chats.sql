-- TOURNEO internal conversations between active registered team members.
begin;

create table public.internal_chats (
  id uuid primary key default gen_random_uuid(),
  participant_a uuid not null references public.profiles(id) on delete cascade,
  participant_b uuid not null references public.profiles(id) on delete cascade,
  opened_by uuid not null references public.profiles(id),
  participant_a_name text not null,
  participant_b_name text not null,
  status text not null default 'open' check (status in ('open','closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  check (participant_a < participant_b),
  check ((status = 'open' and closed_at is null) or (status = 'closed' and closed_at is not null))
);
create unique index internal_chats_one_open_pair
  on public.internal_chats(participant_a, participant_b) where status = 'open';
create index internal_chats_participant_updated on public.internal_chats(participant_a, updated_at desc, created_at desc);
create index internal_chats_participant_b_updated on public.internal_chats(participant_b, updated_at desc, created_at desc);

create table public.internal_chat_messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.internal_chats(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  sender_name text not null,
  body text not null default '' check (length(body) <= 500),
  attachment_path text,
  created_at timestamptz not null default now(),
  check (length(trim(body)) > 0 or attachment_path is not null)
);
create index internal_chat_messages_chat_created on public.internal_chat_messages(chat_id, created_at);

alter table public.internal_chats enable row level security;
alter table public.internal_chat_messages enable row level security;
create policy internal_chats_participant_read on public.internal_chats for select to authenticated
  using ((select auth.uid()) in (participant_a, participant_b)
    and (select public.is_active_user())
    and (status = 'open' or closed_at > now() - interval '90 days'));
create policy internal_chat_messages_participant_read on public.internal_chat_messages for select to authenticated
  using (exists (select 1 from public.internal_chats c where c.id = chat_id
    and (select auth.uid()) in (c.participant_a, c.participant_b)
    and (select public.is_active_user())
    and (c.status = 'open' or c.closed_at > now() - interval '90 days')));
revoke all on public.internal_chats, public.internal_chat_messages from anon, authenticated;
grant select on public.internal_chats, public.internal_chat_messages to authenticated;

create or replace function public.start_internal_chat(p_recipient_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_chat_id uuid; v_a uuid; v_b uuid;
begin
  if v_uid is null or not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  if p_recipient_id is null or p_recipient_id = v_uid then raise exception 'invalid_recipient' using errcode='22023'; end if;
  if not exists (select 1 from public.profiles p where p.id=p_recipient_id and p.active) then raise exception 'recipient_unavailable' using errcode='22023'; end if;
  v_a := least(v_uid,p_recipient_id); v_b := greatest(v_uid,p_recipient_id);
  select c.id into v_chat_id from public.internal_chats c where c.participant_a=v_a and c.participant_b=v_b and c.status='open';
  if v_chat_id is not null then return v_chat_id; end if;
  insert into public.internal_chats(participant_a,participant_b,opened_by,participant_a_name,participant_b_name)
    select v_a,v_b,v_uid,pa.full_name,pb.full_name from public.profiles pa, public.profiles pb where pa.id=v_a and pb.id=v_b
    returning id into v_chat_id;
  return v_chat_id;
exception when unique_violation then
  select c.id into v_chat_id from public.internal_chats c where c.participant_a=v_a and c.participant_b=v_b and c.status='open';
  return v_chat_id;
end; $$;

create or replace function public.send_internal_chat_message(p_chat_id uuid,p_body text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_name text; v_message_id uuid; v_body text := trim(coalesce(p_body,''));
begin
  if v_uid is null or not (select public.is_active_user()) then raise exception 'active_user_required' using errcode='42501'; end if;
  if length(v_body)>500 or length(v_body)=0 then raise exception 'message_required' using errcode='22023'; end if;
  select p.full_name into v_name from public.profiles p where p.id=v_uid;
  insert into public.internal_chat_messages(chat_id,sender_id,sender_name,body)
    select c.id,v_uid,v_name,v_body from public.internal_chats c where c.id=p_chat_id and c.status='open' and v_uid in (c.participant_a,c.participant_b)
    returning id into v_message_id;
  if not found then raise exception 'chat_unavailable' using errcode='42501'; end if;
  update public.internal_chats set updated_at=now() where id=p_chat_id;
  return v_message_id;
end; $$;

create or replace function public.send_internal_chat_attachment(p_chat_id uuid,p_path text,p_body text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_name text; v_id uuid;
begin
  if v_uid is null or not (select public.is_active_user()) then raise exception 'active_user_required' using errcode='42501'; end if;
  if p_path is null or p_path !~ ('^'||p_chat_id::text||'/[A-Za-z0-9._-]+$') or length(trim(coalesce(p_body,'')))>500 then raise exception 'invalid_attachment' using errcode='22023'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id='internal-chat-attachments' and o.name=p_path) then raise exception 'attachment_not_found' using errcode='22023'; end if;
  select p.full_name into v_name from public.profiles p where p.id=v_uid;
  insert into public.internal_chat_messages(chat_id,sender_id,sender_name,body,attachment_path)
    select c.id,v_uid,v_name,trim(coalesce(p_body,'')),p_path from public.internal_chats c
    where c.id=p_chat_id and c.status='open' and v_uid in (c.participant_a,c.participant_b) returning id into v_id;
  if v_id is null then raise exception 'chat_unavailable' using errcode='42501'; end if;
  update public.internal_chats set updated_at=now() where id=p_chat_id;
  return v_id;
end; $$;

create or replace function public.close_internal_chat(p_chat_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
  update public.internal_chats set status='closed',closed_at=now(),updated_at=now() where id=p_chat_id and status='open';
  if not found then raise exception 'chat_unavailable' using errcode='22023'; end if;
end; $$;

revoke all on function public.start_internal_chat(uuid), public.send_internal_chat_message(uuid,text), public.send_internal_chat_attachment(uuid,text,text), public.close_internal_chat(uuid) from public, anon;
grant execute on function public.start_internal_chat(uuid), public.send_internal_chat_message(uuid,text), public.send_internal_chat_attachment(uuid,text,text), public.close_internal_chat(uuid) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('internal-chat-attachments','internal-chat-attachments',false,1048576,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false,file_size_limit=1048576,allowed_mime_types=array['image/jpeg','image/png','image/webp'];
create policy internal_chat_attachment_read on storage.objects for select to authenticated
  using (bucket_id='internal-chat-attachments' and exists (
    select 1 from public.internal_chats c where c.id::text=(storage.foldername(name))[1]
      and (select auth.uid()) in (c.participant_a,c.participant_b)
      and (select public.is_active_user())
      and (c.status='open' or c.closed_at > now()-interval '90 days')));
create policy internal_chat_attachment_insert on storage.objects for insert to authenticated
  with check (bucket_id='internal-chat-attachments' and (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    and exists (select 1 from public.internal_chats c where c.id::text=(storage.foldername(name))[1]
      and c.status='open' and (select auth.uid()) in (c.participant_a,c.participant_b) and (select public.is_active_user())));

do $$ begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='internal_chats') then alter publication supabase_realtime add table public.internal_chats; end if;
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='internal_chat_messages') then alter publication supabase_realtime add table public.internal_chat_messages; end if;
  end if;
end $$;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.unschedule(jobid) from cron.job where jobname = 'tourneo-internal-chat-retention-daily';
select cron.schedule(
  'tourneo-internal-chat-retention-daily', '25 3 * * *',
  $$select net.http_post(
    url := 'https://btrzviszmgqeirijyjaw.supabase.co/functions/v1/tourneo-internal-chat-cleanup',
    headers := jsonb_build_object('Content-Type','application/json','apikey','sb_publishable_gWSQe9qUVQTOrqsY20Jg_g_zpcW6UHe'),
    body := '{"action":"cleanup_expired"}'::jsonb
  );$$
);
commit;
