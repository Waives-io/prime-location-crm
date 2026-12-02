-- 022: Leah's calendar (stage 1): meetings with clients, marked done with or without a summary, and several rows of "היום" at once.
-- Additive only: one new table and new functions, nothing is changed or deleted. Safe to run twice.
-- Run BEFORE the app push. Until it runs, the app has no "יומן" tab (everything else works as before).

-- ───────────── meetings: date + time are Israel wall time ─────────────
create table if not exists public.meetings (
  id         uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  date       date not null,
  time       time not null,
  dur        smallint not null default 60 check (dur between 5 and 720),   -- minutes
  place      text check (char_length(place) <= 300),
  note       text check (char_length(note) <= 2000),
  done_at    timestamptz,                                                   -- "בוצע", with or without a summary
  call_id    uuid references public.contact_calls(id) on delete set null,   -- the line it wrote in the call log
  created_at timestamptz not null default now()
);
create index if not exists meetings_date on public.meetings (date, time);
create index if not exists meetings_contact on public.meetings (contact_id);
alter table public.meetings enable row level security;
revoke all on public.meetings from anon, public;
grant select on public.meetings to authenticated;
drop policy if exists member_read on public.meetings;
create policy member_read on public.meetings for select to authenticated using (public.is_member());

-- ───────────── RPCs ─────────────
-- create or edit: p = { id, contact_id, date, time, dur, place?, note? }. The id comes from the app, so a retry after a timeout
-- updates the same row instead of adding a second meeting. "done" is never changed here.
create or replace function public.meeting_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r meetings; v_date date := nullif(p->>'date', '')::date; v_time time := nullif(p->>'time', '')::time;
  v_dur int := coalesce(nullif(p->>'dur', '')::int, 60); v_today date := (now() at time zone 'Asia/Jerusalem')::date;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if not exists (select 1 from contacts where id = (p->>'contact_id')::uuid) then raise exception 'איש הקשר לא נמצא' using errcode = '22023'; end if;
  if v_date is null or v_time is null or v_date < v_today - 400 or v_date > v_today + 730 then raise exception 'מועד לא תקין' using errcode = '22023'; end if;
  if v_dur not between 5 and 720 then raise exception 'משך לא תקין' using errcode = '22023'; end if;
  insert into meetings (id, contact_id, date, time, dur, place, note)
  values (coalesce(nullif(p->>'id', '')::uuid, gen_random_uuid()), (p->>'contact_id')::uuid, v_date, v_time, v_dur,
          nullif(btrim(coalesce(p->>'place', '')), ''), nullif(btrim(coalesce(p->>'note', '')), ''))
  on conflict (id) do update set contact_id = excluded.contact_id, date = excluded.date, time = excluded.time, dur = excluded.dur,
    place = excluded.place, note = excluded.note
  returning * into r;
  return to_jsonb(r);
end $$;

-- cancel a meeting (its call-log line, if any, stays); returns the row for undo
create or replace function public.meeting_delete(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r meetings;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  delete from meetings where id = p_id returning * into r;
  return to_jsonb(r);
end $$;

create or replace function public.meeting_restore(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r meetings;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  insert into meetings (id, contact_id, date, time, dur, place, note, done_at, call_id, created_at)
  select x.id, x.contact_id, x.date, x.time, x.dur, x.place, x.note, x.done_at,
         case when exists (select 1 from contact_calls c where c.id = x.call_id) then x.call_id end, x.created_at
  from jsonb_populate_record(null::meetings, p) x
  where exists (select 1 from contacts where id = x.contact_id)
  on conflict (id) do nothing returning * into r;
  return to_jsonb(r);
end $$;

-- "בוצע" on a meeting, with or without a summary: p = { id, call: <call_save p, type 'פגישה'> }.
-- The call-log line is written in the same transaction (a follow-up in it becomes a row of "היום" on that day).
create or replace function public.meeting_done(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m meetings; v_call jsonb;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  select * into m from meetings where id = (p->>'id')::uuid for update;
  if m.id is null then raise exception 'הפגישה לא נמצאה' using errcode = '22023'; end if;
  if m.done_at is not null then raise exception 'הפגישה כבר סומנה' using errcode = '22023'; end if;
  if jsonb_typeof(p->'call') <> 'object' or (p->'call'->>'contact_id')::uuid is distinct from m.contact_id or p->'call'->>'type' <> 'פגישה'
     or nullif(p->'call'->>'id', '') is not null then raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  v_call := call_save(p->'call');
  update meetings set done_at = now(), call_id = (v_call->>'id')::uuid where id = m.id returning * into m;
  return jsonb_build_object('meeting', to_jsonb(m), 'call', v_call);
end $$;

-- its undo: p = { id, reopen_fu? } removes the call-log line and opens the meeting again
create or replace function public.meeting_undone(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_call uuid; v_found boolean;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  select call_id, true into v_call, v_found from meetings where id = (p->>'id')::uuid for update;
  if not coalesce(v_found, false) then return; end if;
  update meetings set done_at = null, call_id = null where id = (p->>'id')::uuid;
  if v_call is not null then delete from contact_calls where id = v_call; end if;
  -- the follow-up that line closed opens again (stays closed if another one was opened meanwhile)
  if nullif(p->>'reopen_fu', '') is not null then perform call_close_fu((p->>'reopen_fu')::uuid, false); end if;
end $$;

-- several rows of "היום" at once, all or nothing: p = { rows: [<today_done p>, …], meetings: [<meeting_done p>, …] }
-- → { calls: [<call or null per row>], meetings: [<meeting_done result per meeting>] }
create or replace function public.bulk_done(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare x jsonb; v_calls jsonb := '[]'; v_meets jsonb := '[]';
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if jsonb_typeof(coalesce(p->'rows', '[]')) <> 'array' or jsonb_typeof(coalesce(p->'meetings', '[]')) <> 'array'
     or jsonb_array_length(coalesce(p->'rows', '[]')) + jsonb_array_length(coalesce(p->'meetings', '[]')) > 100 then
    raise exception 'בקשה לא תקינה' using errcode = '22023'; end if;
  for x in select * from jsonb_array_elements(coalesce(p->'rows', '[]')) loop v_calls := v_calls || jsonb_build_array(today_done(x)); end loop;
  for x in select * from jsonb_array_elements(coalesce(p->'meetings', '[]')) loop v_meets := v_meets || jsonb_build_array(meeting_done(x)); end loop;
  return jsonb_build_object('calls', v_calls, 'meetings', v_meets);
end $$;

-- its undo, all or nothing: p = { rows: [<today_undo p>, …], meetings: [<meeting_undone p>, …] }
create or replace function public.bulk_undo(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare x jsonb;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  for x in select * from jsonb_array_elements(coalesce(p->'meetings', '[]')) loop perform meeting_undone(x); end loop;
  for x in select * from jsonb_array_elements(coalesce(p->'rows', '[]')) loop perform today_undo(x); end loop;
end $$;

revoke execute on function public.meeting_save(jsonb), public.meeting_delete(uuid), public.meeting_restore(jsonb), public.meeting_done(jsonb),
  public.meeting_undone(jsonb), public.bulk_done(jsonb), public.bulk_undo(jsonb) from public, anon;
grant execute on function public.meeting_save(jsonb), public.meeting_delete(uuid), public.meeting_restore(jsonb), public.meeting_done(jsonb),
  public.meeting_undone(jsonb), public.bulk_done(jsonb), public.bulk_undo(jsonb) to authenticated;
