-- 019: the "היום" screen (phase 1): a call log per person with follow-ups, ✓ / "אחר כך" marks, reminder settings.
-- Additive only: three new things, nothing is changed or deleted. Safe to run twice.
-- Run BEFORE the app push. Until it runs, the app keeps its old home screen.

-- ───────────── call log (יומן שיחות): one row per conversation, per person (not per deal) ─────────────
create table if not exists public.contact_calls (
  id           uuid primary key default gen_random_uuid(),
  contact_id   uuid not null references public.contacts(id) on delete cascade,
  deal_module  text check (deal_module in ('lead', 'owner')),        -- the card it was written from (for "back"), optional
  deal_id      uuid,
  at           date not null default ((now() at time zone 'Asia/Jerusalem')::date),
  type         text not null check (type in ('שיחה', 'וואטסאפ', 'פגישה', 'בוצע')),
  text         text check (char_length(text) <= 4000),
  fu_date      date,                                                -- "נדרש פולואפ": when to come back
  fu_what      text check (char_length(fu_what) <= 300),
  fu_closed_at timestamptz,
  created_at   timestamptz not null default now(),
  check (fu_date is not null or (fu_what is null and fu_closed_at is null))
);
create index if not exists contact_calls_contact_at on public.contact_calls (contact_id, at desc);
-- at most one open follow-up per person
create unique index if not exists contact_calls_one_open_fu on public.contact_calls (contact_id) where fu_date is not null and fu_closed_at is null;
alter table public.contact_calls enable row level security;
revoke all on public.contact_calls from anon, public;
grant select on public.contact_calls to authenticated;
drop policy if exists member_read on public.contact_calls;
create policy member_read on public.contact_calls for select to authenticated using (public.is_member());

-- ───────────── marks: ✓ (done) and "אחר כך" (snoozed until) on a row of "היום" ─────────────
-- The rows themselves are computed in the app from the data; a mark only remembers what Leah did with one.
-- key = kind:source ids:source date[:level], e.g. deadline:<lead id>:2026-12-14:7
create table if not exists public.today_marks (
  key        text primary key check (key ~ '^(fu|bday|deadline|excl|sign|match|share|nocontact):[0-9a-f:|.-]{1,200}$'),
  status     text not null check (status in ('done', 'snoozed')),
  until      date,
  label      text check (char_length(label) <= 200),               -- what the row said, for the past days view
  contact_id uuid references public.contacts(id) on delete cascade,
  done_at    timestamptz not null default now(),
  check ((status = 'snoozed') = (until is not null))
);
alter table public.today_marks enable row level security;
revoke all on public.today_marks from anon, public;
grant select on public.today_marks to authenticated;
drop policy if exists member_read on public.today_marks;
create policy member_read on public.today_marks for select to authenticated using (public.is_member());

-- ───────────── settings: cadence + reminder levels; go_live = the day this file ran ─────────────
insert into public.app_settings (key, value) values ('today', jsonb_build_object(
  'lead', 30, 'owner', 14, 'deadline', jsonb_build_array(14, 7, 3), 'excl', jsonb_build_array(14, 7, 3),
  'go_live', to_char((now() at time zone 'Asia/Jerusalem')::date, 'YYYY-MM-DD')))
on conflict (key) do nothing;

-- ───────────── RPCs ─────────────
-- save a summary: p = { id?, contact_id, deal_module?, deal_id?, type, text?, fu_date?, fu_what?, closes_fu? }
-- A NEW summary closes the person's open follow-up (that conversation was the follow-up), in the same transaction.
-- closes_fu = false: a line written by ✓ on another reminder (a birthday, a match) leaves the follow-up open.
create or replace function public.call_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r contact_calls; o contact_calls; v_id uuid := nullif(p->>'id', '')::uuid; v_contact uuid := (p->>'contact_id')::uuid;
  v_fu date := nullif(p->>'fu_date', '')::date; v_today date := (now() at time zone 'Asia/Jerusalem')::date;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if not exists (select 1 from contacts where id = v_contact) then raise exception 'איש הקשר לא נמצא' using errcode = '22023'; end if;
  if v_id is not null then
    select * into o from contact_calls where id = v_id and contact_id = v_contact;
    if o.id is null then raise exception 'הסיכום לא נמצא' using errcode = '22023'; end if;
  end if;
  -- the date range applies to a new or changed follow-up date (an old summary keeps its old date when its text is fixed)
  if v_fu is not null and v_fu is distinct from o.fu_date and (v_fu < v_today - 1 or v_fu > v_today + 730) then raise exception 'תאריך פולואפ לא תקין' using errcode = '22023'; end if;
  if coalesce(p->>'deal_module', '') not in ('', 'lead', 'owner') then raise exception 'מודול לא תקין' using errcode = '22023'; end if;
  if v_id is null then
    if v_fu is not null or coalesce((p->>'closes_fu')::boolean, true) then
      update contact_calls set fu_closed_at = now() where contact_id = v_contact and fu_date is not null and fu_closed_at is null;
    end if;
    insert into contact_calls (contact_id, deal_module, deal_id, type, text, fu_date, fu_what)
    values (v_contact, nullif(p->>'deal_module', ''), nullif(p->>'deal_id', '')::uuid, p->>'type',
            nullif(btrim(coalesce(p->>'text', '')), ''), v_fu, case when v_fu is not null then nullif(btrim(coalesce(p->>'fu_what', '')), '') end)
    returning * into r;
  else
    -- an edit that leaves this follow-up open replaces the person's other open one (a closed one that keeps its date stays closed)
    if v_fu is not null and (o.fu_date is distinct from v_fu or o.fu_closed_at is null) then
      update contact_calls set fu_closed_at = now() where contact_id = v_contact and id <> v_id and fu_date is not null and fu_closed_at is null;
    end if;
    update contact_calls set type = p->>'type', text = nullif(btrim(coalesce(p->>'text', '')), ''),
      fu_date = v_fu, fu_what = case when v_fu is not null then nullif(btrim(coalesce(p->>'fu_what', '')), '') end,
      fu_closed_at = case when v_fu is null then null when fu_date is distinct from v_fu then null else fu_closed_at end
    where id = v_id and contact_id = v_contact returning * into r;
    if r.id is null then raise exception 'הסיכום לא נמצא' using errcode = '22023'; end if;
  end if;
  return to_jsonb(r);
end $$;

create or replace function public.call_delete(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r contact_calls;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  delete from contact_calls where id = p_id returning * into r;
  return to_jsonb(r);
end $$;

-- put a deleted summary back exactly as it was (undo)
create or replace function public.call_restore(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r contact_calls;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  insert into contact_calls (id, contact_id, deal_module, deal_id, at, type, text, fu_date, fu_what, fu_closed_at, created_at)
  select x.id, x.contact_id, x.deal_module, x.deal_id, x.at, x.type, x.text, x.fu_date, x.fu_what,
         -- if another follow-up was opened meanwhile, this one comes back closed
         case when x.fu_date is not null and x.fu_closed_at is null and exists (select 1 from contact_calls c where c.contact_id = x.contact_id and c.fu_date is not null and c.fu_closed_at is null)
              then now() else x.fu_closed_at end, x.created_at
  from jsonb_populate_record(null::contact_calls, p) x
  where exists (select 1 from contacts where id = x.contact_id)
  on conflict (id) do nothing returning * into r;
  return to_jsonb(r);
end $$;

-- ✓ on a follow-up row (p_closed = true) and its undo (false); the undo leaves it closed if another follow-up was opened meanwhile
create or replace function public.call_close_fu(p_id uuid, p_closed boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r contact_calls;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  update contact_calls c set fu_closed_at = case when p_closed then now() end
  where c.id = p_id and c.fu_date is not null
    and (p_closed or not exists (select 1 from contact_calls x where x.contact_id = c.contact_id and x.id <> c.id and x.fu_date is not null and x.fu_closed_at is null))
  returning * into r;
  return to_jsonb(r);
end $$;

-- p = { key, status: 'done'|'snoozed', until?, label?, contact_id? }
create or replace function public.mark_set(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r today_marks; v_until date := nullif(p->>'until', '')::date; v_today date := (now() at time zone 'Asia/Jerusalem')::date;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if p->>'status' = 'snoozed' and (v_until is null or v_until < v_today or v_until > v_today + 400) then
    raise exception 'תאריך לא תקין' using errcode = '22023'; end if;
  insert into today_marks (key, status, until, label, contact_id, done_at)
  values (p->>'key', p->>'status', case when p->>'status' = 'snoozed' then v_until end, left(p->>'label', 200), nullif(p->>'contact_id', '')::uuid, now())
  on conflict (key) do update set status = excluded.status, until = excluded.until, label = excluded.label,
    contact_id = excluded.contact_id, done_at = excluded.done_at
  returning * into r;
  return to_jsonb(r);
end $$;

create or replace function public.mark_clear(p_key text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  delete from today_marks where key = p_key;
end $$;

-- ✓ on a row of "היום", all or nothing: p = { call?: <call_save p>, marks: [<mark_set p>, …] } → the saved call (or null)
create or replace function public.today_done(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_call jsonb; m jsonb;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if jsonb_typeof(p->'marks') <> 'array' or jsonb_array_length(p->'marks') > 50 then raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  if jsonb_typeof(p->'call') = 'object' then v_call := call_save(p->'call'); end if;
  for m in select * from jsonb_array_elements(p->'marks') loop perform mark_set(m); end loop;
  return v_call;
end $$;

-- its undo, all or nothing: p = { keys: [...], call_id?, reopen_fu? } (the follow-up stays closed if another one is open)
create or replace function public.today_undo(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if jsonb_typeof(p->'keys') <> 'array' then raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  delete from today_marks where key in (select jsonb_array_elements_text(p->'keys'));
  if nullif(p->>'call_id', '') is not null then delete from contact_calls where id = (p->>'call_id')::uuid; end if;
  if nullif(p->>'reopen_fu', '') is not null then perform call_close_fu((p->>'reopen_fu')::uuid, false); end if;
end $$;

-- p = { lead, owner, deadline: [a,b,c], excl: [a,b,c] }; go_live is kept
create or replace function public.save_today_settings(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb; k text; i int;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  foreach k in array array['lead', 'owner'] loop
    if jsonb_typeof(p->k) <> 'number' or (p->>k)::numeric not between 1 and 365 or (p->>k)::numeric % 1 <> 0 then
      raise exception 'מספר ימים לא תקין' using errcode = '22023'; end if;
  end loop;
  foreach k in array array['deadline', 'excl'] loop
    if jsonb_typeof(p->k) <> 'array' or jsonb_array_length(p->k) <> 3 then raise exception 'רמות לא תקינות' using errcode = '22023'; end if;
    for i in 0..2 loop
      if jsonb_typeof(p->k->i) <> 'number' or (p->k->>i)::numeric not between 1 and 99 or (p->k->>i)::numeric % 1 <> 0
         or (i > 0 and (p->k->>i)::int >= (p->k->>(i - 1))::int) then
        raise exception 'רמות לא תקינות' using errcode = '22023'; end if;
    end loop;
  end loop;
  select value into v from app_settings where key = 'today';
  v := jsonb_build_object('lead', (p->>'lead')::int, 'owner', (p->>'owner')::int, 'deadline', p->'deadline', 'excl', p->'excl',
    'go_live', coalesce(v->>'go_live', to_char((now() at time zone 'Asia/Jerusalem')::date, 'YYYY-MM-DD')));
  insert into app_settings (key, value) values ('today', v) on conflict (key) do update set value = excluded.value;
  return v;
end $$;

revoke execute on function public.call_save(jsonb), public.call_delete(uuid), public.call_restore(jsonb), public.call_close_fu(uuid, boolean),
  public.mark_set(jsonb), public.mark_clear(text), public.save_today_settings(jsonb), public.today_done(jsonb), public.today_undo(jsonb) from public, anon;
grant execute on function public.call_save(jsonb), public.call_delete(uuid), public.call_restore(jsonb), public.call_close_fu(uuid, boolean),
  public.mark_set(jsonb), public.mark_clear(text), public.save_today_settings(jsonb), public.today_done(jsonb), public.today_undo(jsonb) to authenticated;
