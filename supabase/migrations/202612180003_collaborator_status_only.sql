begin;
create or replace function public.admin_collaborator_status_only(p_order uuid,p_driver uuid,p_tour uuid,p_previous text,p_status text)
returns void language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; actor uuid:=auth.uid();
begin
 if actor is null or public.is_admin() is not true then raise exception 'admin_required' using errcode='42501'; end if;
 if p_status is null or p_status not in ('assigned','in_delivery','delivered','not_delivered','cancelled') then raise exception 'Statut invalide'; end if;
 select * into o from public.orders where id=p_order for update;
 if not found or o.source_system is distinct from 'collaborator' or p_driver is null or o.assigned_driver_id is distinct from p_driver or p_tour is null or o.tour_id is distinct from p_tour or o.status is distinct from p_previous or o.status='pending' then raise exception 'Commande modifiée. Actualise la tournée.'; end if;
 perform 1 from public.tours where id=p_tour and driver_id=p_driver and status in ('planned','in_progress') for update;
 if not found then raise exception 'Tournée indisponible'; end if;
 if o.status=p_status then return; end if;
 if coalesce(o.collected_amount,0)<>0 or exists(select from public.cash_entries where order_id=p_order)
 or exists(select from public.collaborator_delivery_declarations where order_id=p_order and status in ('pending','approved'))
 then raise exception 'Une déclaration ou une écriture existe déjà. Vérifie la caisse avant de corriger cette commande.'; end if;
 perform set_config('tourneo.status_only',p_order::text,true);
 update public.orders set status=p_status,
 collected_amount=case when p_status='delivered' then 0 else null end,
 started_at=case when p_status='assigned' then null when p_status in ('in_delivery','delivered') then coalesce(started_at,now()) else started_at end,
 delivered_at=case when p_status='delivered' then now() end,
 cancelled_at=case when p_status='cancelled' then now() end,
 cancellation_reason=case when p_status='cancelled' then 'Annulation administrative' end,
 non_delivery_reason=case when p_status='not_delivered' then 'Non-livraison indiquée par un administrateur' end,
 updated_at=now() where id=p_order;
 perform set_config('tourneo.status_only','',true);
 insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
 values(p_order,actor,'admin_status_override',o.status,p_status,jsonb_build_object('note','Statut uniquement, sans encaissement'));
 if exists(select from public.cash_entries where order_id=p_order) then raise exception 'Mouvement de caisse inattendu'; end if;
end $$;
revoke all on function public.admin_collaborator_status_only(uuid,uuid,uuid,text,text) from public,anon;
grant execute on function public.admin_collaborator_status_only(uuid,uuid,uuid,text,text) to authenticated;


create or replace function public.guard_collaborator_delivery() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.source_system='collaborator' then
    if new.source_system is distinct from old.source_system
       or new.collaborator_request_id is distinct from old.collaborator_request_id then
      raise exception 'collaborator_delivery_locked';
    end if;
    -- Administrative reassignment is allowed only before delivery begins.
    if (select public.is_admin()) and not exists (
      select 1 from public.collaborator_delivery_declarations d where d.order_id=old.id
    ) and (
      (old.status='assigned' and new.status='pending' and new.assigned_driver_id is null and new.tour_id is null)
      or (old.status='pending' and new.status='assigned' and old.assigned_driver_id is null
          and old.tour_id is null and new.assigned_driver_id is not null and new.tour_id is not null)
    ) then return new; end if;
    if new.assigned_driver_id is distinct from old.assigned_driver_id
       or new.tour_id is distinct from old.tour_id then raise exception 'collaborator_delivery_locked'; end if;
    if current_setting('tourneo.status_only',true)=old.id::text and public.is_admin()
       and coalesce(old.collected_amount,0)=0 and coalesce(new.collected_amount,0)=0 then return new; end if;
    if not (old.status='assigned' and new.status='in_delivery') then
      if not ((old.status='in_delivery' or (old.status='delivered' and old.collected_amount=0 and public.is_admin())) and new.status='delivered' and exists(
        select 1 from public.collaborator_delivery_declarations d where d.order_id=old.id and d.status='approved'
      )) then raise exception 'collaborator_delivery_review_required'; end if;
    end if;
  end if;
  return new;
end $$;

create or replace function public.admin_review_collaborator_delivery(p_order uuid,p_approve boolean)
returns void language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; d public.collaborator_delivery_declarations%rowtype; r public.collaborator_requests%rowtype; e uuid;
begin
 if not (select public.is_admin()) then raise exception 'admin_required' using errcode='42501'; end if;
 if p_approve is null then raise exception 'decision_required'; end if;
 select * into o from public.orders where id=p_order for update;
 if not found or o.source_system<>'collaborator' then raise exception 'order_not_found'; end if;
 select * into d from public.collaborator_delivery_declarations where order_id=p_order for update;
 if not found then raise exception 'declaration_not_found'; end if;
 if d.status='approved' and p_approve then return; end if;
 if d.status<>'pending' or not (o.status='in_delivery' or (o.status='delivered' and o.collected_amount=0)) then raise exception 'declaration_not_pending'; end if;
 select * into r from public.collaborator_requests where id=o.collaborator_request_id for update;
 if p_approve then
  e:=public.admin_record_collaborator_entry(r.collaborator_id,'payment',d.amount_cents,'[]'::jsonb,'Encaissement commande #'||o.order_number::text,p_order);
  update public.collaborator_delivery_declarations set status='approved',entry_id=e,reviewed_at=now(),reviewed_by=(select auth.uid()) where order_id=p_order;
  update public.orders set status='delivered',collected_amount=d.amount_cents,delivered_at=coalesce(delivered_at,now()),updated_at=now() where id=p_order;
  insert into public.cash_entries(tour_id,order_id,entry_type,amount,note,created_by,idempotency_key)
  values(o.tour_id,p_order,'collection',d.amount_cents,'Encaissement collaborateur validé',d.driver_id,'collab-delivery:'||p_order::text);
 else
  update public.collaborator_delivery_declarations set status='rejected',reviewed_at=now(),reviewed_by=(select auth.uid()) where order_id=p_order;
 end if;
 insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
 values(p_order,(select auth.uid()),case when p_approve then 'delivered' else 'collaborator_payment_rejected' end,o.status,
 case when p_approve then 'delivered' else o.status end,jsonb_build_object('amount_cents',d.amount_cents,'entry_id',e));
end $$;
create or replace function public.admin_deliver_collaborator_order(p_order uuid,p_driver uuid,p_tour uuid,p_cents bigint,p_note text)
returns void language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; d public.collaborator_delivery_declarations%rowtype; actor uuid := auth.uid();
begin
 if actor is null or public.is_admin() is not true then raise exception 'admin_required' using errcode='42501'; end if;
 if p_cents is null or p_cents<=0 or p_cents>9007199254740991 or nullif(btrim(p_note),'') is null or length(p_note)>500 then raise exception 'Montant ou motif invalide'; end if;
 select * into o from public.orders where id=p_order for update;
 if not found or o.source_system is distinct from 'collaborator' or p_driver is null or o.assigned_driver_id is distinct from p_driver or p_tour is null or o.tour_id is distinct from p_tour then raise exception 'Affectation modifiée. Actualise la tournée.'; end if;
 if o.status not in ('assigned','in_delivery') and not (o.status='delivered' and o.collected_amount=0) then raise exception 'Commande déjà traitée'; end if;
 perform 1 from public.tours where id=p_tour and driver_id=p_driver and status in ('planned','in_progress') for update;
 if not found then raise exception 'Tournée indisponible'; end if;
 if exists(select from public.cash_entries where order_id=p_order and entry_type='collection') then raise exception 'Encaissement déjà enregistré'; end if;
 select * into d from public.collaborator_delivery_declarations where order_id=p_order for update;
 if found and (d.status='approved' or (d.status='pending' and (d.amount_cents<>p_cents or d.driver_id<>p_driver))) then raise exception 'Contrôle la déclaration existante avant de continuer'; end if;
 if o.status='assigned' then
   update public.orders set status='in_delivery',updated_at=now() where id=p_order;
 end if;
 update public.tours set status='in_progress',started_at=coalesce(started_at,now()),updated_at=now() where id=p_tour and status='planned';
 insert into public.collaborator_delivery_declarations as decl(order_id,driver_id,amount_cents)
 values(p_order,p_driver,p_cents)
 on conflict(order_id) do update set driver_id=p_driver,amount_cents=p_cents,status='pending',declared_at=now(),reviewed_at=null,reviewed_by=null,entry_id=null where decl.status='rejected';
 insert into public.order_events(order_id,actor_id,action,old_status,new_status,details)
 values(p_order,actor,'collaborator_payment_declared',o.status,'in_delivery',jsonb_build_object('amount_cents',p_cents,'note',p_note,'manual',true,'driver_id',p_driver));
 perform public.admin_review_collaborator_delivery(p_order,true);
 if (select count(*) from public.cash_entries where order_id=p_order and entry_type='collection')<>1 or not exists(select from public.cash_entries where order_id=p_order and driver_id=p_driver and entry_type='collection' and amount=p_cents) then raise exception 'Encaissement non vérifié'; end if;
end $$;
revoke all on function public.admin_deliver_collaborator_order(uuid,uuid,uuid,bigint,text) from public,anon;
grant execute on function public.admin_deliver_collaborator_order(uuid,uuid,uuid,bigint,text) to authenticated;
notify pgrst,'reload schema';
commit;
