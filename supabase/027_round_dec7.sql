-- 027: Leah's weekly round (Galli, 2026-12-07). Nothing is deleted. Safe to run twice.
--   • Loading clients from a file: a row with a name, a mobile and an email comes in as a regular client, not a draft.
--   • The drafts already loaded from a file that have those three are approved now (the "טיוטה" mark goes away).
--   • Matches: "נדחו" keeps a rejected pair for N days (default 60, set in הגדרות → התאמות); after that it leaves the
--     list and does NOT come back as a suggestion. save_match_settings accepts "dismiss_days" (1–365).

update public.lead_deals d set is_draft = false
  from public.contacts c
 where d.contact_id = c.id and d.is_draft and d.status = 'active' and c.import_id is not null
   and c.phone is not null and nullif(btrim(coalesce(c.email, '')), '') is not null and c.name <> 'ללא שם';
update public.owner_deals d set is_draft = false
  from public.contacts c
 where d.contact_id = c.id and d.is_draft and d.status = 'active' and c.import_id is not null
   and c.phone is not null and nullif(btrim(coalesce(c.email, '')), '') is not null and c.name <> 'ללא שם';

update public.app_settings set value = value || '{"dismiss_days":60}'::jsonb
 where key = 'match_settings' and not (value ? 'dismiss_days');

create or replace function public.save_match_settings(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare w jsonb := p->'weights'; m jsonb := p->'must'; c jsonb := p->'colors'; k text; v int; s int := 0; v_clean jsonb; v_days int;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if coalesce((p->>'version')::int, 0) <> 1 or jsonb_typeof(w) <> 'object' or jsonb_typeof(m) <> 'object' then
    raise exception 'הגדרות לא תקינות' using errcode = '22023'; end if;
  if not (w ? 'yield') then   -- older app (6 weights): keep the stored yield weight
    w := w || jsonb_build_object('yield', coalesce((select (value->'weights'->>'yield')::int from app_settings where key = 'match_settings'), 0));
  end if;
  if (select count(*) from jsonb_object_keys(w)) <> 7 or (select count(*) from jsonb_object_keys(m)) <> 4 then
    raise exception 'הגדרות לא תקינות' using errcode = '22023'; end if;
  foreach k in array array['category', 'area', 'purpose', 'size', 'budget', 'height', 'yield'] loop
    if jsonb_typeof(w->k) is distinct from 'number' then raise exception 'משקל חסר: %', k using errcode = '22023'; end if;
    v := (w->>k)::int;
    if v < 0 or v > 100 or (w->>k)::numeric <> v then raise exception 'משקל לא תקין: %', k using errcode = '22023'; end if;
    s := s + v;
  end loop;
  if s <> 100 then raise exception 'סכום המשקלים חייב להיות 100 (עכשיו %)', s using errcode = '22023'; end if;
  foreach k in array array['deal_type', 'category', 'area', 'purpose'] loop
    if jsonb_typeof(m->k) is distinct from 'boolean' then raise exception 'תנאי חובה לא תקין: %', k using errcode = '22023'; end if;
  end loop;
  if c is null or jsonb_typeof(c) = 'null' then   -- older app: keep what is stored
    c := coalesce((select value->'colors' from app_settings where key = 'match_settings'), '{"green":75,"yellow":50}'::jsonb);
  else
    if jsonb_typeof(c) <> 'object' or (select count(*) from jsonb_object_keys(c)) <> 2 then
      raise exception 'צבעים לא תקינים' using errcode = '22023'; end if;
    foreach k in array array['green', 'yellow'] loop
      if jsonb_typeof(c->k) is distinct from 'number' or (c->>k)::numeric <> (c->>k)::numeric::int
         or (c->>k)::int < 0 or (c->>k)::int > 100 then
        raise exception 'צבע לא תקין: %', k using errcode = '22023'; end if;
    end loop;
    if (c->>'green')::int <= (c->>'yellow')::int then
      raise exception 'הירוק צריך להתחיל מעל הצהוב' using errcode = '22023'; end if;
  end if;
  -- how long a rejected pair stays in "נדחו" (027); an older app that does not send it keeps what is stored
  if p ? 'dismiss_days' then
    if jsonb_typeof(p->'dismiss_days') <> 'number' or (p->>'dismiss_days')::numeric <> (p->>'dismiss_days')::numeric::int
       or (p->>'dismiss_days')::int < 1 or (p->>'dismiss_days')::int > 365 then
      raise exception 'מספר ימים לא תקין (1–365)' using errcode = '22023'; end if;
    v_days := (p->>'dismiss_days')::int;
  else
    v_days := coalesce((select (value->>'dismiss_days')::int from app_settings where key = 'match_settings'), 60);
  end if;
  v_clean := jsonb_build_object('version', 1, 'weights', w, 'must', m, 'dismiss_days', v_days,
    'colors', jsonb_build_object('green', (c->>'green')::int, 'yellow', (c->>'yellow')::int));
  insert into app_settings (key, value) values ('match_settings', v_clean)
  on conflict (key) do update set value = excluded.value;
  return v_clean;
end $$;

create or replace function public.contacts_import(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid := (p->>'id')::uuid; v_type text := p->>'type'; x jsonb; v_phone text; v_p2 text; v_cat uuid; v_src uuid; v_c uuid; v_draft boolean;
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
    if v_t = 'lead' then insert into lead_deals (contact_id, is_draft, category_ids) values (v_c, v_draft, case when v_cat is null then '{}'::uuid[] else array[v_cat] end);
    else insert into owner_deals (contact_id, is_draft, category_ids) values (v_c, v_draft, case when v_cat is null then '{}'::uuid[] else array[v_cat] end); end if;
    v_added := v_added + 1;
  end loop;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end $$;
