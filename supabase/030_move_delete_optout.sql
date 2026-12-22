-- Prime Location CRM – migration 030 (2026-12-22). Run AFTER 029. Safe to run twice.
--   • "העברה לבעלים" / "העברה למתעניינים": a card moves to the other side; the old card goes to the archive. With an undo.
--   • deleting drafts Leah ticked (never one with a signing agreement).
--   • "לא לשלוח תפוצה": a client who asked to be removed is left out of every "שליחה לתפוצה".
-- Running this file deletes nothing: it adds columns and functions. Rows are deleted only when Leah deletes drafts in the app.
-- Run BEFORE the app push. Until it runs, the app hides these three actions (everything else works as before).
begin;

-- ───────────── new columns ─────────────
alter table public.contacts    add column if not exists bc_optout_at timestamptz;   -- asked not to get "תפוצה" (WhatsApp or mail)
alter table public.lead_deals  add column if not exists moved_to uuid;              -- the owner card it became
alter table public.owner_deals add column if not exists moved_to uuid;              -- the lead card it became

-- ───────────── "לא לשלוח תפוצה" ─────────────
-- emails of an earlier send that still wait for this client are skipped too
create or replace function public.contact_bc_optout(p_id uuid, p_out boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  update contacts set bc_optout_at = case when p_out then coalesce(bc_optout_at, now()) end where id = p_id;
  if not found then raise exception 'הלקוח לא נמצא' using errcode = 'P0002'; end if;
  if p_out then
    update broadcast_sends set status = 'skipped', error = 'ביקש/ה לא לקבל תפוצה' where contact_id = p_id and status = 'pending';
  end if;
end $$;

-- a send made on a device that did not see the removal yet: the email is skipped here
create or replace function public.broadcast_sends_optout() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform 1 from contacts where id = new.contact_id for share;   -- a removal being saved right now finishes first
  if new.status = 'pending' and exists (select 1 from contacts where id = new.contact_id and bc_optout_at is not null) then
    new.status := 'skipped'; new.error := 'ביקש/ה לא לקבל תפוצה';
  end if;
  return new;
end $$;
drop trigger if exists broadcast_sends_optout on public.broadcast_sends;
create trigger broadcast_sends_optout before insert on public.broadcast_sends for each row execute function public.broadcast_sends_optout();

-- ───────────── move a card to the other side ─────────────
-- p = { module: 'lead'|'owner' (where it is now), deal_id, new_id (from the app: a retry moves once), kind?, address?, looking? }
-- The new card gets the client, the category and the notes. Calls and meetings belong to the client, so they stay;
-- the calls written from the old card point to the new one. Complete (owner: deal + address, lead: what they look for)
-- = a regular card, otherwise a draft. The old card is archived with moved_to; the app does not list a moved draft.
create or replace function public.deal_move(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_from text := p->>'module'; v_old uuid := (p->>'deal_id')::uuid; v_new uuid := (p->>'new_id')::uuid;
  v_kind text := nullif(p->>'kind', ''); v_addr text := nullif(left(btrim(coalesce(p->>'address', '')), 300), '');
  v_look text := nullif(left(btrim(coalesce(p->>'looking', '')), 1000), ''); v_contact uuid; v_cats uuid[]; v_notes text; v_status text; v_moved uuid;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if v_from is null or v_from not in ('lead', 'owner') or v_old is null or v_new is null
     or (v_kind is not null and v_kind not in ('sale', 'rent', 'both')) then
    raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  if v_from = 'lead' then
    select contact_id, category_ids, notes, status, moved_to into v_contact, v_cats, v_notes, v_status, v_moved from lead_deals where id = v_old for update;
  else
    select contact_id, category_ids, notes, status, moved_to into v_contact, v_cats, v_notes, v_status, v_moved from owner_deals where id = v_old for update;
  end if;
  if v_contact is null then raise exception 'הכרטיס לא נמצא' using errcode = 'P0002'; end if;
  if v_moved = v_new and v_status <> 'active' then return jsonb_build_object('id', v_new); end if;   -- a retry
  if v_status <> 'active' then raise exception 'הכרטיס כבר בארכיון' using errcode = '22023'; end if;
  if v_from = 'lead' then
    insert into owner_deals (id, contact_id, is_draft, category_ids, notes, deal_kind, address)
    values (v_new, v_contact, v_kind is null or v_addr is null, v_cats, v_notes, v_kind, v_addr);
    update lead_deals set status = 'irrelevant', closed_at = now(), moved_to = v_new where id = v_old;
    update contact_calls set deal_module = 'owner', deal_id = v_new where deal_module = 'lead' and deal_id = v_old;
  else
    insert into lead_deals (id, contact_id, is_draft, category_ids, notes)
    values (v_new, v_contact, v_look is null, v_cats, nullif(concat_ws(E'\n', v_look, v_notes), ''));
    update owner_deals set status = 'irrelevant', closed_at = now(), moved_to = v_new where id = v_old;
    update contact_calls set deal_module = 'lead', deal_id = v_new where deal_module = 'owner' and deal_id = v_old;
  end if;
  return jsonb_build_object('id', v_new);
end $$;

-- "ביטול" right after it: the new card goes, the old one is active again. Refused once the new card was edited or used.
create or replace function public.deal_move_undo(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_from text := p->>'module'; v_old uuid := (p->>'deal_id')::uuid; v_new uuid := (p->>'new_id')::uuid; v_ok boolean;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if v_from is null or v_from not in ('lead', 'owner') then raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  if v_from = 'lead' then
    perform 1 from lead_deals where id = v_old and moved_to = v_new and status <> 'active' for update;
    if not found then raise exception 'אין מה לבטל' using errcode = 'P0002'; end if;
    select updated_at = created_at and jsonb_array_length(photos) = 0 into v_ok from owner_deals where id = v_new for update;
    if v_ok is not true or exists (select 1 from signing_requests where owner_deal_id = v_new or items @> jsonb_build_array(jsonb_build_object('owner_deal_id', v_new)))
       or exists (select 1 from property_shares where owner_deal_id = v_new)
       or exists (select 1 from property_documents where owner_deal_id = v_new) then
      raise exception 'הכרטיס החדש כבר עודכן, אי אפשר לבטל' using errcode = '22023'; end if;
    delete from owner_deals where id = v_new;
    update lead_deals set status = 'active', closed_at = null, moved_to = null where id = v_old;
    update contact_calls set deal_module = 'lead', deal_id = v_old where deal_module = 'owner' and deal_id = v_new;
  else
    perform 1 from owner_deals where id = v_old and moved_to = v_new and status <> 'active' for update;
    if not found then raise exception 'אין מה לבטל' using errcode = 'P0002'; end if;
    select updated_at = created_at and jsonb_array_length(photos) = 0 into v_ok from lead_deals where id = v_new for update;
    if v_ok is not true or exists (select 1 from signing_requests where lead_deal_id = v_new) or exists (select 1 from property_shares where lead_deal_id = v_new) then
      raise exception 'הכרטיס החדש כבר עודכן, אי אפשר לבטל' using errcode = '22023'; end if;
    delete from lead_deals where id = v_new;
    update owner_deals set status = 'active', closed_at = null, moved_to = null where id = v_old;
    update contact_calls set deal_module = 'owner', deal_id = v_old where deal_module = 'lead' and deal_id = v_new;
  end if;
end $$;

-- ───────────── delete the drafts Leah ticked: p = { lead: [ids], owner: [ids] } ─────────────
-- Only drafts. One whose client has a signing agreement stays. The client goes too (with calls, meetings, reminders and
-- links sent to them) unless they have another card. Returns { deleted, locked, files, docs }: the files the app then removes from storage.
create or replace function public.drafts_delete(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_m text; v_id uuid; v_c uuid; v_photos jsonb; v_n int := 0; v_locked int := 0; v_files jsonb := '[]'; v_docs jsonb := '[]';
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if jsonb_typeof(coalesce(p->'lead', '[]')) <> 'array' or jsonb_typeof(coalesce(p->'owner', '[]')) <> 'array'
     or jsonb_array_length(coalesce(p->'lead', '[]')) + jsonb_array_length(coalesce(p->'owner', '[]')) > 2000 then
    raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  for v_m, v_id in
    select 'lead', x::uuid from jsonb_array_elements_text(coalesce(p->'lead', '[]')) x
    union all select 'owner', x::uuid from jsonb_array_elements_text(coalesce(p->'owner', '[]')) x
  loop
    v_c := null;
    if v_m = 'lead' then select contact_id, photos into v_c, v_photos from lead_deals where id = v_id and is_draft and status = 'active' for update;
    else select contact_id, photos into v_c, v_photos from owner_deals where id = v_id and is_draft and status = 'active' for update; end if;
    if v_c is null then continue; end if;   -- completed or deleted meanwhile
    perform 1 from contacts where id = v_c for update;   -- no agreement or link can be added to this client while we look
    if exists (select 1 from signing_requests where contact_id = v_c or lead_deal_id = v_id or owner_deal_id = v_id
                 or items @> jsonb_build_array(jsonb_build_object('owner_deal_id', v_id))) then
      v_locked := v_locked + 1; continue; end if;
    v_files := v_files || coalesce((select jsonb_agg(f) from jsonb_array_elements(v_photos) ph, lateral (values (ph->>'path'), (ph->>'thumb')) t(f) where f is not null), '[]');
    if v_m = 'lead' then
      delete from lead_deals where id = v_id;
      delete from owner_deals d where d.contact_id = v_c and d.moved_to = v_id and d.is_draft and d.status <> 'active'   -- the hidden draft it was moved from
        and jsonb_array_length(d.photos) = 0 and not exists (select 1 from property_shares s where s.owner_deal_id = d.id)
        and not exists (select 1 from property_documents o where o.owner_deal_id = d.id);
    else
      v_docs := v_docs || coalesce((select jsonb_agg(path) from property_documents where owner_deal_id = v_id), '[]');
      delete from property_shares where owner_deal_id = v_id;
      delete from owner_deals where id = v_id;
      delete from lead_deals d where d.contact_id = v_c and d.moved_to = v_id and d.is_draft and d.status <> 'active' and jsonb_array_length(d.photos) = 0
        and not exists (select 1 from property_shares s where s.lead_deal_id = d.id);
    end if;
    v_n := v_n + 1;
    if not exists (select 1 from lead_deals where contact_id = v_c) and not exists (select 1 from owner_deals where contact_id = v_c) then
      delete from property_shares where contact_id = v_c;
      delete from contacts where id = v_c;   -- calls, meetings, reminders and broadcast lines go with it (cascade)
    end if;
  end loop;
  return jsonb_build_object('deleted', v_n, 'locked', v_locked, 'files', v_files, 'docs', v_docs);
end $$;

revoke execute on function public.contact_bc_optout(uuid, boolean), public.deal_move(jsonb), public.deal_move_undo(jsonb), public.drafts_delete(jsonb),
  public.broadcast_sends_optout() from public, anon;
grant execute on function public.contact_bc_optout(uuid, boolean), public.deal_move(jsonb), public.deal_move_undo(jsonb), public.drafts_delete(jsonb) to authenticated;

commit;
