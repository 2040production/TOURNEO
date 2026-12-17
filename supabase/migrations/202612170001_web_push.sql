begin;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists supabase_vault with schema vault;

create table public.web_push_subscriptions (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 endpoint text not null unique,
 p256dh text not null,
 auth_key text not null,
 updated_at timestamptz not null default now()
);
alter table public.web_push_subscriptions enable row level security;
revoke all on public.web_push_subscriptions from public,anon,authenticated;
create table public.web_push_queue (
 id bigint generated always as identity primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 event_key text not null,
 title text not null,
 body text not null,
 created_at timestamptz not null default now(),
 attempts integer not null default 0,
 next_attempt timestamptz not null default now(),
 leased_until timestamptz,
 unique(user_id,event_key)
);
alter table public.web_push_queue enable row level security;
revoke all on public.web_push_queue from public,anon,authenticated;

create function public.register_web_push(p_endpoint text,p_p256dh text,p_auth text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or p_endpoint !~ '^https://([a-zA-Z0-9-]+[.])*(push[.]services[.]mozilla[.]com|fcm[.]googleapis[.]com|web[.]push[.]apple[.]com|notify[.]windows[.]com|push[.]apple[.]com)/'
    or length(p_endpoint)>2048 or p_p256dh !~ '^[A-Za-z0-9_-]{80,100}$' or p_auth !~ '^[A-Za-z0-9_-]{20,30}$' then
  raise exception 'invalid_subscription' using errcode='22023';
 end if;
 insert into public.web_push_subscriptions(user_id,endpoint,p256dh,auth_key)
 values(auth.uid(),p_endpoint,p_p256dh,p_auth)
 on conflict(endpoint) do update set user_id=excluded.user_id,p256dh=excluded.p256dh,auth_key=excluded.auth_key,updated_at=now();
end $$;
create function public.unregister_web_push(p_endpoint text)
returns void language sql security definer set search_path='' as $$
 delete from public.web_push_subscriptions where user_id=auth.uid() and endpoint=p_endpoint;
$$;
revoke all on function public.register_web_push(text,text,text),public.unregister_web_push(text) from public,anon;
grant execute on function public.register_web_push(text,text,text),public.unregister_web_push(text) to authenticated;

create function public.enqueue_web_push(p_user uuid,p_key text,p_title text,p_body text)
returns void language sql security definer set search_path='' as $$
 insert into public.web_push_queue(user_id,event_key,title,body)
 select p_user,p_key,p_title,p_body where exists(select 1 from public.web_push_subscriptions where user_id=p_user)
 on conflict(user_id,event_key) do nothing;
$$;
revoke all on function public.enqueue_web_push(uuid,text,text,text) from public,anon,authenticated;
create function public.claim_web_push()
returns table(id bigint,user_id uuid,title text,body text,subscriptions jsonb)
language plpgsql security definer set search_path='' as $$
begin
 return query with picked as (
  select q.id from public.web_push_queue q where q.next_attempt<=now() and (q.leased_until is null or q.leased_until<now())
  order by q.id limit 50 for update skip locked
 ), claimed as (
  update public.web_push_queue q set leased_until=now()+interval '3 minutes',attempts=q.attempts+1
  from picked p where q.id=p.id returning q.*
 )
 select c.id,c.user_id,c.title,c.body,coalesce((select jsonb_agg(jsonb_build_object('endpoint',s.endpoint,'keys',jsonb_build_object('p256dh',s.p256dh,'auth',s.auth_key)))
 from public.web_push_subscriptions s where s.user_id=c.user_id),'[]'::jsonb) from claimed c;
end $$;
create function public.finish_web_push(p_id bigint,p_retry boolean,p_gone text[])
returns void language plpgsql security definer set search_path='' as $$
begin
 delete from public.web_push_subscriptions s using public.web_push_queue q
 where q.id=p_id and s.user_id=q.user_id and s.endpoint=any(coalesce(p_gone,'{}'::text[]));
 if p_retry then
  update public.web_push_queue set leased_until=null,next_attempt=now()+interval '2 minutes' where id=p_id and attempts<5;
  delete from public.web_push_queue where id=p_id and attempts>=5;
 else delete from public.web_push_queue where id=p_id; end if;
end $$;
create function public.web_push_dispatch_secret() returns text
language sql security definer set search_path='' as $$
 select decrypted_secret from vault.decrypted_secrets where name='web_push_dispatch' limit 1;
$$;
revoke all on function public.claim_web_push(),public.finish_web_push(bigint,boolean,text[]),public.web_push_dispatch_secret() from public,anon,authenticated;
grant execute on function public.claim_web_push(),public.finish_web_push(bigint,boolean,text[]),public.web_push_dispatch_secret() to service_role;
do $$
begin
 if not exists(select 1 from vault.secrets where name='web_push_dispatch') then
  perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'web_push_dispatch');
 end if;
end $$;

create function public.push_to_admins(p_key text,p_title text,p_body text) returns void
language plpgsql security definer set search_path='' as $$
declare u uuid;
begin
 for u in select id from public.profiles where role='admin' and active loop
  perform public.enqueue_web_push(u,p_key,p_title,p_body);
 end loop;
end $$;
revoke all on function public.push_to_admins(text,text,text) from public,anon,authenticated;
create function public.tourneo_push_event() returns trigger
language plpgsql security definer set search_path='' as $$
declare k text; u uuid; r record;
begin
 k:=tg_table_name||':'||new.id::text;
 if tg_table_name='orders' then
  if tg_op='INSERT' then
   perform public.push_to_admins(k,'Nouvelle commande','Une commande est à traiter.');
  elsif new.assigned_driver_id is not null and
   (new.assigned_driver_id is distinct from old.assigned_driver_id or new.status is distinct from old.status) then
   perform public.enqueue_web_push(new.assigned_driver_id,k||':'||new.status||':'||new.updated_at::text,'Commande mise à jour','Consulte ta tournée TOURNEO.');
  end if;
 elsif tg_table_name='internal_chat_messages' then
  select case when participant_a=new.sender_id then participant_b else participant_a end into u
  from public.internal_chats where id=new.chat_id and new.sender_id in (participant_a,participant_b) and status='open';
  perform public.enqueue_web_push(u,k,'Nouveau message','Une discussion interne a été mise à jour.');
 elsif tg_table_name='collaborator_order_messages' then
  for r in select o.assigned_driver_id as uid from public.orders o where o.id=new.order_id
   union select c.collaborator_id from public.orders o join public.collaborator_requests c on c.id=o.collaborator_request_id where o.id=new.order_id
  loop if r.uid is distinct from new.sender_id then perform public.enqueue_web_push(r.uid,k,'Nouveau message','Discussion de commande mise à jour.'); end if; end loop;
  if not exists(select 1 from public.profiles where id=new.sender_id and role='admin') then
   perform public.push_to_admins(k,'Nouveau message','Discussion de commande mise à jour.');
  end if;
 elsif tg_table_name='driver_payroll_entries' then
  perform public.enqueue_web_push(new.driver_id,k,'Rémunération mise à jour','Un mouvement de rémunération est disponible.');
 elsif tg_table_name='stock_movements' then
  if new.movement_type='replenishment' and new.driver_id is not null then
   perform public.enqueue_web_push(new.driver_id,k,'Réassort reçu','Ton stock a été mis à jour.');
  end if;
 elsif tg_table_name='collaborator_requests' then
  if tg_op='INSERT' then perform public.push_to_admins(k,'Nouvelle demande','Une commande collaborateur est à traiter.');
  elsif new.status is distinct from old.status then
   perform public.enqueue_web_push(new.collaborator_id,k||':'||new.status,'Demande mise à jour','Consulte ta commande.');
  end if;
 end if;
 return new;
end $$;
revoke all on function public.tourneo_push_event() from public,anon,authenticated;
create trigger push_orders after insert or update of status,assigned_driver_id on public.orders for each row execute function public.tourneo_push_event();
create trigger push_internal_messages after insert on public.internal_chat_messages for each row execute function public.tourneo_push_event();
create trigger push_collab_messages after insert on public.collaborator_order_messages for each row execute function public.tourneo_push_event();
create trigger push_payroll after insert on public.driver_payroll_entries for each row execute function public.tourneo_push_event();
create trigger push_stock after insert on public.stock_movements for each row execute function public.tourneo_push_event();
create trigger push_collab_requests after insert or update of status on public.collaborator_requests for each row execute function public.tourneo_push_event();
select cron.schedule('web-push-dispatch','* * * * *',
 $job$select net.http_post(url:='https://btrzviszmgqeirijyjaw.supabase.co/functions/v1/web-push-dispatch',
 headers:=jsonb_build_object('Content-Type','application/json','apikey','eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJ0cnp2aXN6bWdxZWlyaWp5amF3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4MzQ1MDcsImV4cCI6MjExMjQxMDUwN30.EjZoW3qq_-1aGocFVysjr2P7U77vq8vVdBvOqKKSNHs','Authorization','Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJ0cnp2aXN6bWdxZWlyaWp5amF3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4MzQ1MDcsImV4cCI6MjExMjQxMDUwN30.EjZoW3qq_-1aGocFVysjr2P7U77vq8vVdBvOqKKSNHs','x-dispatch-secret',public.web_push_dispatch_secret()),
 body:='{}'::jsonb,timeout_milliseconds:=60000);$job$);
notify pgrst,'reload schema';
commit;

