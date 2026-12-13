begin;
update public.cali29_status_sync_outbox stale
set delivered_at=now(),
    last_error='Superseded: a later status for this order was already delivered to CALI29.'
where stale.delivered_at is null
  and exists (
    select 1
    from public.cali29_status_sync_outbox newer
    where newer.external_reference=stale.external_reference
      and newer.id>stale.id
      and newer.delivered_at is not null
  );
notify pgrst,'reload schema';
commit;
