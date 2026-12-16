begin;
-- Administrators may read a newly uploaded photo before the hold is saved.
create policy hold_photo_admin_read on storage.objects for select to authenticated
 using(bucket_id='order-hold-photos' and (select public.is_admin()));
create function public.limit_order_hold_photos() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.order_holds where reference=new.reference for update;
 if not exists(select 1 from public.order_hold_photos where reference=new.reference and path=new.path)
 and (select count(*) from public.order_hold_photos where reference=new.reference)>=4 then
  raise exception 'maximum_four_photos';
 end if;
 return new;
end $$;
create trigger limit_order_hold_photos before insert on public.order_hold_photos
 for each row execute function public.limit_order_hold_photos();
revoke all on function public.limit_order_hold_photos() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
