-- 023: "שליחה לרשימה" (WhatsApp one by one + personal emails from Leah's Gmail) and loading clients from a file (הגדרות).
-- Additive only: new tables, new columns with defaults, new functions; apply_deal_extras is the 021 version plus one line
-- (saving a draft owner from the form completes it, like a lead). Safe to run twice.
-- Run BEFORE the app push. Until it runs, the app hides "שליחה לרשימה" and "טעינת לקוחות" (everything else works as before).

-- ───────────── contacts: import batch, mail opt-out ─────────────
alter table public.contacts add column if not exists import_id uuid;                                   -- the file it came from (undo)
alter table public.contacts add column if not exists mail_optout_at timestamptz;                       -- pressed "להסרה מהרשימה"
create index if not exists contacts_import on public.contacts (import_id) where import_id is not null;
-- the unsubscribe link in each email: its own table, so the app (which reads contacts) never downloads the tokens.
-- Made when a client's first email is sent; only the Edge Function "mail" reads it.
create table if not exists public.contact_mail_tokens (
  contact_id uuid primary key references public.contacts(id) on delete cascade,
  token      uuid not null unique default gen_random_uuid()
);
alter table public.contact_mail_tokens enable row level security;
revoke all on public.contact_mail_tokens from anon, authenticated, public;

-- an owner loaded from a file has only contact details: a draft (no matches) until Leah completes it, like a draft lead (010)
alter table public.owner_deals add column if not exists is_draft boolean not null default false;

-- ───────────── broadcasts: one row per send, one row per recipient ─────────────
create table if not exists public.broadcasts (
  id         uuid primary key,
  created_at timestamptz not null default now(),
  channel    text not null check (channel in ('wa', 'mail')),
  subject    text check (char_length(subject) <= 300),
  body       text not null check (char_length(body) between 1 and 10000),
  n_to       int not null default 0
);
create table if not exists public.broadcast_sends (
  broadcast_id uuid not null references public.broadcasts(id) on delete cascade,
  contact_id   uuid not null references public.contacts(id) on delete cascade,
  status       text not null check (status in ('pending', 'sending', 'sent', 'skipped', 'failed')),
  error        text check (char_length(error) <= 500),
  sent_at      timestamptz,
  primary key (broadcast_id, contact_id)
);
create index if not exists broadcast_sends_contact on public.broadcast_sends (contact_id);
alter table public.broadcasts enable row level security;
alter table public.broadcast_sends enable row level security;
revoke all on public.broadcasts, public.broadcast_sends from anon, public;
grant select on public.broadcasts, public.broadcast_sends to authenticated;
drop policy if exists member_read on public.broadcasts;
create policy member_read on public.broadcasts for select to authenticated using (public.is_member());
drop policy if exists member_read on public.broadcast_sends;
create policy member_read on public.broadcast_sends for select to authenticated using (public.is_member());

-- ───────────── Gmail: Leah's account (the token is readable only by the Edge Function "mail", never by the app) ─────────────
create table if not exists public.mail_account (
  id            smallint primary key default 1 check (id = 1),
  email         text not null,
  refresh_token text not null,
  connected_at  timestamptz not null default now()
);
create table if not exists public.mail_oauth_states (
  state      text primary key,
  created_at timestamptz not null default now()
);
alter table public.mail_account enable row level security;
alter table public.mail_oauth_states enable row level security;
revoke all on public.mail_account, public.mail_oauth_states from anon, authenticated, public;

-- ───────────── RPCs ─────────────
-- the connected Gmail address (or null); the token itself never leaves the database
create or replace function public.mail_status() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  return (select jsonb_build_object('email', email, 'connected_at', connected_at) from mail_account where id = 1);
end $$;

-- start "חיבור Gmail": a one-time code the Edge Function checks when Google sends Leah back (15 minutes)
create or replace function public.mail_auth_begin() returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  delete from mail_oauth_states where created_at < now() - interval '15 minutes';
  insert into mail_oauth_states (state) values (v);
  return v;
end $$;

create or replace function public.mail_disconnect() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  delete from mail_account where id = 1;
end $$;

-- WhatsApp one by one, logged when Leah stops or finishes: p = { id, body, to: [contact ids], sent: [contact ids] }.
-- The id comes from the app, so a retry after a timeout does not log twice.
create or replace function public.broadcast_wa_log(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid := (p->>'id')::uuid; r broadcasts;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if jsonb_typeof(p->'to') <> 'array' or jsonb_typeof(p->'sent') <> 'array' or jsonb_array_length(p->'to') > 2000 then
    raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  select * into r from broadcasts where id = v_id;
  if r.id is not null then return to_jsonb(r); end if;
  insert into broadcasts (id, channel, body, n_to) values (v_id, 'wa', btrim(p->>'body'), jsonb_array_length(p->'to')) returning * into r;
  insert into broadcast_sends (broadcast_id, contact_id, status, sent_at)
  select v_id, c.id, case when c.id::text in (select jsonb_array_elements_text(p->'sent')) then 'sent' else 'skipped' end,
         case when c.id::text in (select jsonb_array_elements_text(p->'sent')) then now() end
  from contacts c where c.id::text in (select jsonb_array_elements_text(p->'to'))
  on conflict do nothing;
  return to_jsonb(r);
end $$;

-- personal emails: p = { id, subject, body, to: [contact ids] } → the broadcast + how many wait for the Edge Function.
-- Who has no email, or pressed "להסרה מהרשימה", is logged as skipped.
create or replace function public.broadcast_mail_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid := (p->>'id')::uuid; r broadcasts; v_pending int;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if not exists (select 1 from mail_account where id = 1) then raise exception 'המייל עוד לא מחובר' using errcode = '22023'; end if;
  if jsonb_typeof(p->'to') <> 'array' or jsonb_array_length(p->'to') > 2000 or nullif(btrim(p->>'subject'), '') is null then
    raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  select * into r from broadcasts where id = v_id;
  if r.id is null then
    insert into broadcasts (id, channel, subject, body, n_to) values (v_id, 'mail', btrim(p->>'subject'), btrim(p->>'body'), jsonb_array_length(p->'to'))
    returning * into r;
    insert into broadcast_sends (broadcast_id, contact_id, status)
    select v_id, c.id, case when nullif(c.email, '') is not null and c.mail_optout_at is null then 'pending' else 'skipped' end
    from contacts c where c.id::text in (select jsonb_array_elements_text(p->'to'))
    on conflict do nothing;
  end if;
  select count(*) into v_pending from broadcast_sends where broadcast_id = v_id and status = 'pending';
  return to_jsonb(r) || jsonb_build_object('pending', v_pending);
end $$;

-- for the Edge Function only (service role): take the next recipients of an email broadcast, so two runs never send twice.
-- Checked again at this moment: who unsubscribed (or lost the email) since the broadcast was made is skipped.
-- While 'sending', sent_at holds when it was taken. A run that died (an Edge Function lives under 3 minutes) may or may not
-- have sent it, so after 5 minutes it is marked failed, never sent again on its own (no double emails).
create or replace function public.mail_claim(p_broadcast uuid, p_limit int) returns table (contact_id uuid, name text, email text, mail_token uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  update broadcast_sends s set status = 'failed', error = 'לא ברור אם נשלח (השרת נעצר באמצע)', sent_at = null
  where s.broadcast_id = p_broadcast and s.status = 'sending' and s.sent_at < now() - interval '5 minutes';
  update broadcast_sends s set status = 'skipped', error = case when c.mail_optout_at is not null then 'הסיר/ה מרשימת המיילים' else 'אין מייל' end
  from contacts c where c.id = s.contact_id and s.broadcast_id = p_broadcast and s.status = 'pending'
    and (c.mail_optout_at is not null or nullif(btrim(coalesce(c.email, '')), '') is null);
  return query
  with picked as (
    update broadcast_sends s set status = 'sending', sent_at = now()
    where (s.broadcast_id, s.contact_id) in (
      select b.broadcast_id, b.contact_id from broadcast_sends b where b.broadcast_id = p_broadcast and b.status = 'pending'
      order by b.contact_id limit least(greatest(p_limit, 1), 20) for update skip locked)
    returning s.contact_id
  ), tok as (
    insert into contact_mail_tokens (contact_id) select picked.contact_id from picked on conflict (contact_id) do nothing
    returning contact_mail_tokens.contact_id, contact_mail_tokens.token
  )
  select c.id, c.name, c.email, coalesce(t.token, (select m.token from contact_mail_tokens m where m.contact_id = c.id))
  from picked p join contacts c on c.id = p.contact_id left join tok t on t.contact_id = c.id;
end $$;

-- for the Edge Function only: "להסרה מהרשימה" — the client and every email still waiting for them
create or replace function public.mail_optout(p_token uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_c uuid;
begin
  select contact_id into v_c from contact_mail_tokens where token = p_token;
  if v_c is null then return; end if;
  update contacts set mail_optout_at = now() where id = v_c and mail_optout_at is null;
  update broadcast_sends set status = 'skipped', error = 'הסיר/ה מרשימת המיילים' where contact_id = v_c and status = 'pending';
end $$;
revoke execute on function public.mail_optout(uuid) from public, anon, authenticated;
grant execute on function public.mail_optout(uuid) to service_role;
revoke execute on function public.mail_claim(uuid, int) from public, anon, authenticated;
grant execute on function public.mail_claim(uuid, int) to service_role;

-- load clients from a file, all or nothing: p = { id, type: 'lead'|'owner', rows: [{ name, phone, email, cat, src, company?, phone2?, type? }] }.
-- A row's own type (a "מתעניין / בעלים" column in the file) wins over the file's type.
-- A phone already in the app is skipped (nothing is overwritten). A new category / source is added to its list.
-- Each client gets a draft deal of the chosen type with the category. Returns { added, skipped }.
create or replace function public.contacts_import(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid := (p->>'id')::uuid; v_type text := p->>'type'; x jsonb; v_phone text; v_cat uuid; v_src uuid; v_c uuid;
  v_added int := 0; v_skipped int := 0; v_co text;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if v_type not in ('lead', 'owner') or jsonb_typeof(p->'rows') <> 'array' or jsonb_array_length(p->'rows') > 2000 then
    raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  if exists (select 1 from contacts where import_id = v_id) then   -- a retry of the same file
    return jsonb_build_object('added', (select count(*) from contacts where import_id = v_id), 'skipped', 0);
  end if;
  for x in select * from jsonb_array_elements(p->'rows') loop
    v_phone := normalize_phone(x->>'phone');
    if exists (select 1 from contacts where phone = v_phone) then v_skipped := v_skipped + 1; continue; end if;
    if nullif(btrim(x->>'name'), '') is null or nullif(btrim(x->>'cat'), '') is null or nullif(btrim(x->>'src'), '') is null
       or nullif(btrim(x->>'email'), '') is null then raise exception 'חסר שדה חובה בשורה של %', v_phone using errcode = '22023'; end if;
    select id into v_cat from option_lists where list_key = 'category' and lower(btrim(value)) = lower(btrim(x->>'cat')) order by hidden, sort limit 1;
    if v_cat is null then v_cat := (add_option('category', left(btrim(x->>'cat'), 80))).id;
    else update option_lists set hidden = false where id = v_cat and hidden; end if;
    select id into v_src from option_lists where list_key = 'lead_source' and lower(btrim(value)) = lower(btrim(x->>'src')) order by hidden, sort limit 1;
    if v_src is null then v_src := (add_option('lead_source', left(btrim(x->>'src'), 80))).id;
    else update option_lists set hidden = false where id = v_src and hidden; end if;
    v_co := nullif(left(btrim(coalesce(x->>'company', '')), 120), '');
    v_c := null;
    insert into contacts (phone, name, entity_type, company_name, email, phone2, lead_source_id, import_id)
    values (v_phone, left(btrim(x->>'name'), 120), case when v_co is not null then 'company' else 'private' end, v_co,
            left(lower(btrim(x->>'email')), 320), normalize_any_phone(x->>'phone2'), v_src, v_id)
    on conflict (phone) do nothing   -- added a moment ago by another tab: skipped, the rest still loads
    returning id into v_c;
    if v_c is null then v_skipped := v_skipped + 1; continue; end if;
    if coalesce(nullif(x->>'type', ''), v_type) not in ('lead', 'owner') then raise exception 'סוג לקוח לא תקין' using errcode = '22023'; end if;
    if coalesce(nullif(x->>'type', ''), v_type) = 'lead' then insert into lead_deals (contact_id, is_draft, category_ids) values (v_c, true, array[v_cat]);
    else insert into owner_deals (contact_id, is_draft, category_ids) values (v_c, true, array[v_cat]); end if;
    v_added := v_added + 1;
  end loop;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end $$;

-- undo a load (the toast right after it, within a day): removes only clients that file added and nobody touched since —
-- the contact and its draft never edited (updated_at still equals created_at: both are the load's now()), no call, meeting, reminder, signing or message. Others stay.
create or replace function public.contacts_import_undo(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ids uuid[]; v_n int;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  select array_agg(c.id) into v_ids from contacts c where c.import_id = p_id
    and c.created_at > now() - interval '1 day' and c.updated_at = c.created_at
    and not exists (select 1 from lead_deals d where d.contact_id = c.id and (not d.is_draft or d.updated_at <> d.created_at))
    and not exists (select 1 from owner_deals d where d.contact_id = c.id and (not d.is_draft or d.updated_at <> d.created_at))
    and (select count(*) from lead_deals d where d.contact_id = c.id) + (select count(*) from owner_deals d where d.contact_id = c.id) <= 1
    and not exists (select 1 from contact_calls x where x.contact_id = c.id)
    and not exists (select 1 from meetings x where x.contact_id = c.id)
    and not exists (select 1 from today_marks x where x.contact_id = c.id)
    and not exists (select 1 from signing_requests x where x.contact_id = c.id)
    and not exists (select 1 from property_shares x where x.contact_id = c.id)
    and not exists (select 1 from broadcast_sends x where x.contact_id = c.id);
  if v_ids is null then return jsonb_build_object('removed', 0); end if;
  delete from lead_deals where contact_id = any(v_ids);
  delete from owner_deals where contact_id = any(v_ids);
  delete from contacts where id = any(v_ids);
  get diagnostics v_n = row_count;
  return jsonb_build_object('removed', v_n);
end $$;

-- 021's apply_deal_extras + one line: saving an owner from the form completes a draft (a lead's save already does, 010)
create or replace function public.apply_deal_extras(p_module text, p_id uuid, p_contact uuid, p jsonb) returns void
language plpgsql set search_path = public as $$
declare v_cats uuid[]; v_purps uuid[]; c jsonb := p->'contact'; v_txt text; v_lat float8; v_lng float8; v_bm smallint;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if p_module = 'owner' then update owner_deals set is_draft = false where id = p_id and is_draft; end if;
  if p ? 'category_ids' and jsonb_typeof(p->'category_ids') in ('array', 'null') then   -- null or [] clears
    v_cats := opt_ids(p->'category_ids', 'category');
    if p_module = 'lead' then update lead_deals set category_ids = v_cats where id = p_id;
    else update owner_deals set category_ids = v_cats where id = p_id; end if;
  end if;
  if p_module = 'owner' then
    if p ? 'purpose_ids' and jsonb_typeof(p->'purpose_ids') in ('array', 'null') then   -- the order picked; purpose_id = the first
      v_purps := opt_ids(p->'purpose_ids', 'owner_purpose');
      update owner_deals set purpose_ids = v_purps, purpose_id = v_purps[1] where id = p_id;
    else   -- an older app sent only purpose_id: same first purpose keeps the others, a different one replaces them
      update owner_deals set purpose_ids = case when purpose_id is null then '{}'::uuid[]
        when purpose_ids[1] is not distinct from purpose_id then purpose_ids else array[purpose_id] end where id = p_id;
    end if;
    if p ? 'project_name' then
      update owner_deals set project_name = nullif(left(regexp_replace(btrim(coalesce(p->>'project_name', '')), '\s+', ' ', 'g'), 120), '') where id = p_id;
    end if;
    if p ? 'value_override' then
      v_txt := p->>'value_override';
      update owner_deals set value_override = case when v_txt ~ '^[0-9]{1,12}(\.[0-9]+)?$' and v_txt::numeric > 0 then round(v_txt::numeric) end where id = p_id;
    end if;
  end if;
  if jsonb_typeof(c) = 'object' then
    if c ? 'lead_source_id' then
      update contacts set lead_source_id = opt_or_null(c->>'lead_source_id', 'lead_source') where id = p_contact;
    end if;
    if c ? 'email' then   -- null or '' clears
      update contacts set email = nullif(left(lower(btrim(c->>'email')), 320), '') where id = p_contact;
    end if;
    if c ? 'phone2' then   -- null or '' clears; any Israeli number (mobile, 07X, landline), stored as 050-1234567 / 03-1234567
      update contacts set phone2 = normalize_any_phone(c->>'phone2') where id = p_contact;
    end if;
    if c ? 'address' then   -- text, and the place picked from the suggestions (city + point in Israel), or text only
      v_txt := nullif(left(btrim(coalesce(c->>'address', '')), 300), '');
      v_lat := case when coalesce(c->>'address_lat', '') ~ '^-?[0-9]+(\.[0-9]+)?$' then (c->>'address_lat')::float8 end;
      v_lng := case when coalesce(c->>'address_lng', '') ~ '^-?[0-9]+(\.[0-9]+)?$' then (c->>'address_lng')::float8 end;
      if v_txt is null or v_lat is null or v_lng is null or v_lat not between 29 and 34 or v_lng not between 34 and 36.5 then v_lat := null; v_lng := null; end if;
      update contacts set address = v_txt,
        address_city = case when v_txt is not null then nullif(left(btrim(coalesce(c->>'address_city', '')), 80), '') end,
        address_lat = v_lat, address_lng = v_lng where id = p_contact;
    end if;
    if c ? 'birth_month' then   -- null clears all three; an impossible date is refused by contacts_birthday_check
      v_bm := case when coalesce(c->>'birth_month', '') ~ '^[0-9]{1,2}$' then (c->>'birth_month')::smallint end;
      update contacts set birth_month = v_bm,
        birth_day  = case when v_bm is not null and coalesce(c->>'birth_day', '') ~ '^[0-9]{1,2}$' then (c->>'birth_day')::smallint end,
        birth_year = case when v_bm is not null and coalesce(c->>'birth_year', '') ~ '^[0-9]{4}$' then (c->>'birth_year')::smallint end
      where id = p_contact;
    end if;
  end if;
end $$;
revoke execute on function public.apply_deal_extras(text, uuid, uuid, jsonb) from public, anon;
grant execute on function public.apply_deal_extras(text, uuid, uuid, jsonb) to authenticated;

revoke execute on function public.mail_status(), public.mail_auth_begin(), public.mail_disconnect(), public.broadcast_wa_log(jsonb),
  public.broadcast_mail_create(jsonb), public.contacts_import(jsonb), public.contacts_import_undo(uuid) from public, anon;
grant execute on function public.mail_status(), public.mail_auth_begin(), public.mail_disconnect(), public.broadcast_wa_log(jsonb),
  public.broadcast_mail_create(jsonb), public.contacts_import(jsonb), public.contacts_import_undo(uuid) to authenticated;
