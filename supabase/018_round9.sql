-- 018 (round 9): "במו״מ" on a match, several purposes per property, project, manual value, the client's own address,
-- birthday, and private documents per property. Additive only: new columns / tables / functions, nothing is deleted.
-- An older app version keeps working: every new key is applied only when it is sent. Safe to run twice.
begin;

-- ───────────── columns ─────────────
alter table public.owner_deals add column if not exists purpose_ids uuid[] not null default '{}';
update public.owner_deals set purpose_ids = array[purpose_id] where purpose_id is not null and cardinality(purpose_ids) = 0;
alter table public.owner_deals add column if not exists project_name text;
alter table public.owner_deals add column if not exists value_override numeric;
alter table public.owner_deals drop constraint if exists owner_deals_project_name_check;
alter table public.owner_deals add constraint owner_deals_project_name_check check (project_name is null or char_length(project_name) between 1 and 120);
alter table public.owner_deals drop constraint if exists owner_deals_value_override_check;
alter table public.owner_deals add constraint owner_deals_value_override_check check (value_override is null or (value_override > 0 and value_override < 1e12));

alter table public.contacts add column if not exists address text;        -- the client's own address (not the area they search in)
alter table public.contacts add column if not exists address_city text;
alter table public.contacts add column if not exists address_lat float8;
alter table public.contacts add column if not exists address_lng float8;
alter table public.contacts add column if not exists birth_day smallint;
alter table public.contacts add column if not exists birth_month smallint;
alter table public.contacts add column if not exists birth_year smallint;
alter table public.contacts drop constraint if exists contacts_birthday_check;
alter table public.contacts add constraint contacts_birthday_check check (
  (birth_day is null and birth_month is null and birth_year is null)
  or (birth_day is not null and birth_month is not null and birth_month between 1 and 12 and (birth_year is null or birth_year between 1900 and 2100)
      and birth_day between 1 and case
        when birth_month = 2 then case when birth_year is null or (birth_year % 4 = 0 and (birth_year % 100 <> 0 or birth_year % 400 = 0)) then 29 else 28 end
        when birth_month in (4, 6, 9, 11) then 30 else 31 end));

-- ───────────── save: every key only when sent (older apps never clear new data) ─────────────
-- a json list of option ids (or null) → the valid ones of that list, in order, without duplicates
create or replace function public.opt_ids(p jsonb, p_list text) returns uuid[]
language plpgsql stable set search_path = public as $$
declare v uuid[] := '{}'; v_e text; v_u uuid;
begin
  for v_e in select jsonb_array_elements_text(case when jsonb_typeof(p) = 'array' then p else '[]' end) loop
    v_u := opt_or_null(v_e, p_list);
    if v_u is not null and not (v_u = any(v)) then v := v || v_u; end if;
  end loop;
  return v;
end $$;
revoke execute on function public.opt_ids(jsonb, text) from public, anon;
grant execute on function public.opt_ids(jsonb, text) to authenticated;

create or replace function public.apply_deal_extras(p_module text, p_id uuid, p_contact uuid, p jsonb) returns void
language plpgsql set search_path = public as $$
declare v_cats uuid[]; v_purps uuid[]; c jsonb := p->'contact'; v_txt text; v_lat float8; v_lng float8; v_bm smallint;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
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

-- all purposes of a property, in the order picked: "מחסן, מסחר"
create or replace function public.owner_purposes_text(p_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select nullif(string_agg(o.value, ', ' order by x.n), '')
  from owner_deals d
  cross join lateral unnest(case when cardinality(d.purpose_ids) > 0 then d.purpose_ids else array_remove(array[d.purpose_id], null) end) with ordinality x(id, n)
  join option_lists o on o.id = x.id
  where d.id = p_id;
$$;
revoke execute on function public.owner_purposes_text(uuid) from public, anon, authenticated;

-- signing: 015's wrapper (active property, rent fee ≤ 12) unchanged, plus all purposes in the snapshot
create or replace function public.signing_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d owner_deals; v_fee numeric; r jsonb; v_purp text;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if coalesce(nullif(p->>'kind', ''), 'client_order') = 'owner_order' then
    select * into d from owner_deals where id = (p->>'owner_deal_id')::uuid;
    if not found then raise exception 'הנכס לא נמצא'; end if;
    if d.status <> 'active' then raise exception 'הנכס אינו פעיל' using errcode = '22023'; end if;
    v_fee := nullif(p->>'fee_value', '')::numeric;
    if d.deal_kind = 'rent' and v_fee > 12 then raise exception 'דמי תיווך בהשכרה: עד 12 חודשי שכירות' using errcode = '22023'; end if;
  end if;
  r := signing_create_014(p);
  v_purp := owner_purposes_text((p->>'owner_deal_id')::uuid);
  if v_purp is not null then
    update signing_requests set teaser_snapshot = jsonb_set(teaser_snapshot, '{purpose}', to_jsonb(v_purp)) where id = (r->>'id')::uuid;
  end if;
  return r;
end $$;
revoke execute on function public.signing_create(jsonb) from public, anon;
grant execute on function public.signing_create(jsonb) to authenticated;

-- share: 014's function as it is, plus all purposes in the snapshot (documents are never shared)
do $$ begin
  if to_regprocedure('public.share_create_014(jsonb)') is null then
    alter function public.share_create(jsonb) rename to share_create_014; end if;
end $$;
revoke execute on function public.share_create_014(jsonb) from public, anon, authenticated;
create or replace function public.share_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; v_purp text;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  r := share_create_014(p);
  v_purp := owner_purposes_text((p->>'owner_deal_id')::uuid);
  if v_purp is not null then
    update property_shares set snapshot = jsonb_set(snapshot, '{purpose}', to_jsonb(v_purp)) where id = (r->>'id')::uuid;
  end if;
  return r;
end $$;
revoke execute on function public.share_create(jsonb) from public, anon;
grant execute on function public.share_create(jsonb) to authenticated;

-- ───────────── "במו״מ": a match Leah is already working on ─────────────
create table if not exists public.match_progress (
  lead_deal_id  uuid not null references public.lead_deals(id) on delete cascade,
  owner_deal_id uuid not null references public.owner_deals(id) on delete cascade,
  since         timestamptz not null default now(),
  primary key (lead_deal_id, owner_deal_id)
);
alter table public.match_progress enable row level security;
revoke all on public.match_progress from anon, public;
grant select on public.match_progress to authenticated;
drop policy if exists member_read on public.match_progress;
create policy member_read on public.match_progress for select to authenticated using (public.is_member());

-- the first date is kept; p_since only restores a recent original date (undo)
create or replace function public.progress_match(p_lead uuid, p_owner uuid, p_since timestamptz default null) returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare v timestamptz;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if p_since is not null and (p_since > now() or p_since < now() - interval '3 years') then
    raise exception 'תאריך לא תקין' using errcode = '22023'; end if;
  insert into match_progress (lead_deal_id, owner_deal_id, since) values (p_lead, p_owner, coalesce(p_since, now()))
  on conflict (lead_deal_id, owner_deal_id) do nothing;
  select since into v from match_progress where lead_deal_id = p_lead and owner_deal_id = p_owner;
  return v;
end $$;
create or replace function public.unprogress_match(p_lead uuid, p_owner uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  delete from match_progress where lead_deal_id = p_lead and owner_deal_id = p_owner;
end $$;
revoke execute on function public.progress_match(uuid, uuid, timestamptz), public.unprogress_match(uuid, uuid) from public, anon;
grant execute on function public.progress_match(uuid, uuid, timestamptz), public.unprogress_match(uuid, uuid) to authenticated;

-- ───────────── documents of a property (presentation etc.): private, never shared ─────────────
create table if not exists public.property_documents (
  id            uuid primary key default gen_random_uuid(),
  owner_deal_id uuid not null references public.owner_deals(id) on delete cascade,
  path          text not null unique,
  name          text not null check (char_length(name) between 1 and 200),
  size_bytes    bigint not null check (size_bytes > 0 and size_bytes <= 26214400),
  created_at    timestamptz not null default now()
);
create index if not exists property_documents_owner on public.property_documents (owner_deal_id);
alter table public.property_documents enable row level security;
revoke all on public.property_documents from anon, public;
grant select on public.property_documents to authenticated;
drop policy if exists member_read on public.property_documents;
create policy member_read on public.property_documents for select to authenticated using (public.is_member());

-- register an uploaded file: the object must really be in the bucket; its size comes from storage, not from the app
create or replace function public.doc_add(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_deal uuid := nullif(p->>'owner_deal_id', '')::uuid; v_path text := p->>'path'; v_size bigint; r property_documents;
  v_name text := nullif(left(btrim(regexp_replace(coalesce(p->>'name', ''), '[\r\n\t]+', ' ', 'g')), 200), '');
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if v_deal is null or not exists (select 1 from owner_deals where id = v_deal) then raise exception 'הנכס לא נמצא' using errcode = 'P0002'; end if;
  if coalesce(v_path, '') !~ ('^' || v_deal::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|ppt|pptx|doc|docx)$') then
    raise exception 'סוג קובץ לא נתמך' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('property_documents:' || v_deal::text));
  if (select count(*) from property_documents where owner_deal_id = v_deal and path <> v_path) >= 10 then   -- a retry of a saved one is fine
    raise exception 'אפשר לשמור עד 10 מסמכים לנכס' using errcode = '22023'; end if;
  select coalesce((metadata->>'size')::bigint, 0) into v_size from storage.objects where bucket_id = 'deal-docs' and name = v_path;
  if not found then raise exception 'הקובץ לא הועלה' using errcode = 'P0002'; end if;
  if v_size <= 0 or v_size > 26214400 then raise exception 'הקובץ גדול מ־25MB' using errcode = '22023'; end if;
  insert into property_documents (owner_deal_id, path, name, size_bytes)
  values (v_deal, v_path, coalesce(v_name, 'מסמך'), v_size)
  on conflict (path) do update set name = excluded.name   -- a retry of the same upload
  returning * into r;
  return to_jsonb(r);
end $$;
create or replace function public.doc_remove(p_id uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v text;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  delete from property_documents where id = p_id returning path into v;
  return v;   -- the app then deletes the file from storage
end $$;
create or replace function public.doc_in_use(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from property_documents where path = p_name);
$$;
revoke execute on function public.doc_add(jsonb), public.doc_remove(uuid), public.doc_in_use(text) from public, anon;
grant execute on function public.doc_add(jsonb), public.doc_remove(uuid), public.doc_in_use(text) to authenticated;

-- private bucket, 25MB. iPhone often sends Office files as application/octet-stream: the extension (above) is the real check.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('deal-docs', 'deal-docs', false, 26214400, array['application/pdf', 'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/octet-stream'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists deal_docs_select on storage.objects;
drop policy if exists deal_docs_insert on storage.objects;
drop policy if exists deal_docs_delete on storage.objects;
create policy deal_docs_select on storage.objects for select to authenticated
  using (bucket_id = 'deal-docs' and public.is_member());
create policy deal_docs_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'deal-docs' and public.is_member()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|ppt|pptx|doc|docx)$');
create policy deal_docs_delete on storage.objects for delete to authenticated
  using (bucket_id = 'deal-docs' and public.is_member() and not public.doc_in_use(name));

commit;
