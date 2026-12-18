-- Prime Location CRM – migration 029 (2026-12-18). Run AFTER 028. Safe to run twice.
-- Loading clients from a file: the file's notes columns (what the client is looking for, details to check) go into the
-- client's notes. Only the loading function changes (027's, plus the notes); nothing is deleted.
begin;

create or replace function public.contacts_import(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid := (p->>'id')::uuid; v_type text := p->>'type'; x jsonb; v_phone text; v_p2 text; v_cat uuid; v_src uuid; v_c uuid; v_draft boolean;
  v_added int := 0; v_skipped int := 0; v_co text; v_name text; v_mail text; v_t text; v_notes text;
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
    v_notes := nullif(left(btrim(coalesce(x->>'notes', '')), 4000), '');   -- 029: the file's notes columns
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
    -- a name (or a company name), a mobile and an email: a regular client, not a draft (Leah, 2026-12-07); the same rule approves the old drafts above
    v_draft := not (v_name <> 'ללא שם' and v_phone is not null and v_mail is not null);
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
    if v_t = 'lead' then insert into lead_deals (contact_id, is_draft, category_ids, notes) values (v_c, v_draft, case when v_cat is null then '{}'::uuid[] else array[v_cat] end, v_notes);
    else insert into owner_deals (contact_id, is_draft, category_ids, notes) values (v_c, v_draft, case when v_cat is null then '{}'::uuid[] else array[v_cat] end, v_notes); end if;
    v_added := v_added + 1;
  end loop;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end $$;
revoke execute on function public.contacts_import(jsonb) from public, anon;
grant execute on function public.contacts_import(jsonb) to authenticated;

commit;
