begin;
create table public.web_push_test_limits (
 user_id uuid primary key references auth.users(id) on delete cascade,
 last_at timestamptz not null default now()
);
alter table public.web_push_test_limits enable row level security;
revoke all on public.web_push_test_limits from public,anon,authenticated;
create function public.test_my_web_push() returns boolean
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid();
begin
 if u is null then raise exception 'login_required' using errcode='42501'; end if;
 if not exists(select 1 from public.web_push_subscriptions where user_id=u) then
  raise exception 'subscription_required' using errcode='22023';
 end if;
 insert into public.web_push_test_limits(user_id,last_at) values(u,now())
 on conflict(user_id) do update set last_at=excluded.last_at
 where public.web_push_test_limits.last_at < now()-interval '1 minute';
 if not found then return false; end if;
 perform public.enqueue_web_push(u,'test:'||gen_random_uuid()::text,'Test TOURNEO','Les notifications push sont activées sur cet appareil.');
 return true;
end $$;
revoke all on function public.test_my_web_push() from public,anon;
grant execute on function public.test_my_web_push() to authenticated;
commit;
