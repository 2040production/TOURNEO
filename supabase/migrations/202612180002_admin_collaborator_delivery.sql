begin;
create or replace function public.admin_deliver_collaborator_order(p_order uuid,p_driver uuid,p_tour uuid,p_cents bigint,p_note text)
returns void language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; d public.collaborator_delivery_declarations%rowtype; actor uuid := auth.uid();
begin
 if actor is null or public.is_admin() is not true then raise exception 'admin_required' using errcode='42501'; end if;
 if p_cents is null or p_cents<=0 or p_cents>9007199254740991 or nullif(btrim(p_note),'') is null or length(p_note)>500 then raise exception 'Montant ou motif invalide'; end if;
 select * into o from public.orders where id=p_order for update;
 if not found or o.source_system is distinct from 'collaborator' or p_driver is null or o.assigned_driver_id is distinct from p_driver or p_tour is null or o.tour_id is distinct from p_tour then raise exception 'Affectation modifiée. Actualise la tournée.'; end if;
 if o.status not in ('assigned','in_delivery') then raise exception 'Commande déjà traitée'; end if;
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
