-- 026: loading clients from a file loads EVERY row (Galli, 2026-12-04).
--   • contacts.phone (the mobile) is no longer required. When it is there it is still a valid mobile and still unique.
--     A client without a mobile gets "חסר נייד" in the app; a landline goes to phone2.
--   • contacts_import: email, source and category are optional; no name → the company's name → "ללא שם".
--     Duplicates: by mobile; without a mobile, by the other phone; with no phone at all, by name + email.
--   • upsert_contact: a client without a mobile can be edited (by its id) and can get a mobile later, on the same contact.
-- Nothing is deleted. Safe to run twice.

alter table public.contacts alter column phone drop not null;
alter table public.contacts add column if not exists imported_at timestamptz;   -- shown as "נטען מקובץ" on the card
update public.contacts set imported_at = created_at where import_id is not null and imported_at is null;

-- Save a deal's contact. With a mobile: by the mobile, as before (the same phone = the same person).
-- Without one: only an existing contact that has no mobile, by its id (c.id). A contact without a mobile that now gets one keeps its id.
create or replace function public.upsert_contact(c jsonb) returns uuid
language plpgsql set search_path = public as $$
declare v_id uuid; v_type text := coalesce(nullif(c->>'entity_type', ''), 'private'); v_legacy boolean := not (c ? 'v');
  v_phone text; v_own uuid := nullif(c->>'id', '')::uuid;
begin
  if nullif(btrim(coalesce(c->>'phone', '')), '') is null then
    if v_own is null or not exists (select 1 from contacts where id = v_own and phone is null) then
      raise exception 'מספר נייד צריך להכיל 10 ספרות ולהתחיל ב-05' using errcode = '22023';
    end if;
  else
    v_phone := normalize_phone(c->>'phone');
    if v_own is not null and exists (select 1 from contacts where id = v_own and phone is null)
       and not exists (select 1 from contacts where phone = v_phone) then
      update contacts set phone = v_phone where id = v_own;   -- the mobile is added to the same client
    else
      v_own := null;   -- the usual path below
    end if;
  end if;
  if v_own is not null then
    update contacts set name = btrim(c->>'name'), entity_type = v_type,
      company_name = case when v_type = 'company' then nullif(btrim(c->>'company_name'), '') end,
      company_number = case when v_type <> 'company' then null when c ? 'company_number' then nullif(btrim(c->>'company_number'), '') else company_number end,
      broker_license = case when v_type <> 'broker' then null when c ? 'broker_license' then nullif(btrim(c->>'broker_license'), '') else broker_license end
    where id = v_own;
    return v_own;
  end if;
  if v_legacy and exists (select 1 from contacts where phone = v_phone and entity_type = 'broker') then
    v_type := 'broker';
  end if;
  insert into contacts (phone, name, entity_type, company_name, company_number, broker_license)
  values (v_phone, btrim(c->>'name'), v_type,
          case when v_type = 'company' then nullif(btrim(c->>'company_name'), '') end,
          case when v_type = 'company' then nullif(btrim(c->>'company_number'), '') end,
          case when v_type = 'broker' then nullif(btrim(c->>'broker_license'), '') end)
  on conflict (phone) do update set
    name = excluded.name, entity_type = excluded.entity_type, company_name = excluded.company_name,
    company_number = case when c ? 'company_number' or excluded.entity_type <> 'company' then excluded.company_number else contacts.company_number end,
    broker_license = case when excluded.entity_type <> 'broker' then null
                          when c ? 'broker_license' then excluded.broker_license else contacts.broker_license end
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.contacts_import(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid := (p->>'id')::uuid; v_type text := p->>'type'; x jsonb; v_phone text; v_p2 text; v_cat uuid; v_src uuid; v_c uuid;
  v_added int := 0; v_skipped int := 0; v_co text; v_name text; v_mail text; v_t text;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if v_type not in ('lead', 'owner') or jsonb_typeof(p->'rows') <> 'array' or jsonb_array_length(p->'rows') > 2000 then
    raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  -- one load at a time: clients without a mobile have no unique key, so two tabs loading together could add them twice
  perform pg_advisory_xact_lock(hashtext('contacts_import'));
  if exists (select 1 from contacts where import_id = v_id) then   -- a retry of the same file
    return jsonb_build_object('added', (select count(*) from contacts where import_id = v_id), 'skipped', 0);
  end if;
  for x in select * from jsonb_array_elements(p->'rows') loop
    v_phone := case when nullif(btrim(coalesce(x->>'phone', '')), '') is not null then normalize_phone(x->>'phone') end;
    v_p2 := normalize_any_phone(x->>'phone2');
    v_co := nullif(left(btrim(coalesce(x->>'company', '')), 120), '');
    v_name := left(coalesce(nullif(btrim(coalesce(x->>'name', '')), ''), v_co, 'ללא שם'), 120);
    v_mail := nullif(left(lower(btrim(coalesce(x->>'email', ''))), 320), '');
    -- already in the app (or twice in this file)
    if (v_phone is not null and exists (select 1 from contacts where phone = v_phone))
       or (v_phone is null and v_p2 is not null and exists (select 1 from contacts where phone2 = v_p2))
       or (v_phone is null and v_p2 is null and exists (select 1 from contacts where phone is null and phone2 is null
             and lower(name) = lower(v_name) and email is not distinct from v_mail)) then
      v_skipped := v_skipped + 1; continue;
    end if;
    v_cat := null;
    if nullif(btrim(coalesce(x->>'cat', '')), '') is not null then
      select id into v_cat from option_lists where list_key = 'category' and lower(btrim(value)) = lower(btrim(x->>'cat')) order by hidden, sort limit 1;
      if v_cat is null then v_cat := (add_option('category', left(btrim(x->>'cat'), 80))).id;
      else update option_lists set hidden = false where id = v_cat and hidden; end if;
    end if;
    v_src := null;
    if nullif(btrim(coalesce(x->>'src', '')), '') is not null then
      select id into v_src from option_lists where list_key = 'lead_source' and lower(btrim(value)) = lower(btrim(x->>'src')) order by hidden, sort limit 1;
      if v_src is null then v_src := (add_option('lead_source', left(btrim(x->>'src'), 80))).id;
      else update option_lists set hidden = false where id = v_src and hidden; end if;
    end if;
    v_t := coalesce(nullif(x->>'type', ''), v_type);
    if v_t not in ('lead', 'owner') then v_t := 'lead'; end if;
    v_c := null;
    if v_phone is not null then
      insert into contacts (phone, name, entity_type, company_name, email, phone2, lead_source_id, import_id, imported_at)
      values (v_phone, v_name, case when v_co is not null then 'company' else 'private' end, v_co, v_mail, v_p2, v_src, v_id, now())
      on conflict (phone) do nothing   -- added a moment ago by another tab: skipped, the rest still loads
      returning id into v_c;
    else
      insert into contacts (phone, name, entity_type, company_name, email, phone2, lead_source_id, import_id, imported_at)
      values (null, v_name, case when v_co is not null then 'company' else 'private' end, v_co, v_mail, v_p2, v_src, v_id, now())
      returning id into v_c;
    end if;
    if v_c is null then v_skipped := v_skipped + 1; continue; end if;
    if v_t = 'lead' then insert into lead_deals (contact_id, is_draft, category_ids) values (v_c, true, case when v_cat is null then '{}'::uuid[] else array[v_cat] end);
    else insert into owner_deals (contact_id, is_draft, category_ids) values (v_c, true, case when v_cat is null then '{}'::uuid[] else array[v_cat] end); end if;
    v_added := v_added + 1;
  end loop;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end $$;
