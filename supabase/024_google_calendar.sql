-- 024: Leah's Google Calendar (calendar stage 2).
--   • her own Google events show in the app (grey, read-only) — read live by the Edge Function, nothing is stored here;
--   • every meeting set in the app is written to her Google Calendar, and updated / removed with it.
-- Additive only: new columns, one new table, triggers and functions. Nothing is deleted. Safe to run twice.
-- Run BEFORE the app push. Until it runs, the app works as before (no Google events, nothing written to Google).

-- ───────────── which permissions Google gave (mail and / or calendar) ─────────────
alter table public.mail_account add column if not exists scopes text;   -- null = connected before 024 (mail only)

-- ───────────── a meeting's copy in Google ─────────────
alter table public.meetings add column if not exists g_event text;                        -- the Google event id
alter table public.meetings add column if not exists g_rev   integer not null default 1;  -- +1 on every change Google must get
alter table public.meetings add column if not exists g_dirty boolean not null default true;
-- meetings that already ended are not copied to Google (only from today on)
update public.meetings set g_dirty = false
 where g_event is null and g_dirty and date < (now() at time zone 'Asia/Jerusalem')::date;
create index if not exists meetings_g_dirty on public.meetings (date) where g_dirty;

-- a meeting deleted in the app: its Google event waits here until the Edge Function removes it
create table if not exists public.g_deletes (
  event_id   text primary key,
  created_at timestamptz not null default now()
);
alter table public.g_deletes enable row level security;
revoke all on public.g_deletes from anon, authenticated, public;

create or replace function public.meetings_g_touch() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if (new.contact_id, new.date, new.time, new.dur, new.place, new.note) is distinct from (old.contact_id, old.date, old.time, old.dur, old.place, old.note) then
    new.g_rev := old.g_rev + 1; new.g_dirty := true;
  end if;
  return new;
end $$;
drop trigger if exists meetings_g_touch on public.meetings;
create trigger meetings_g_touch before update on public.meetings for each row execute function public.meetings_g_touch();

create or replace function public.meetings_g_gone() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.g_event is not null then insert into g_deletes (event_id) values (old.g_event) on conflict do nothing; end if;
  return old;
end $$;
drop trigger if exists meetings_g_gone on public.meetings;
create trigger meetings_g_gone after delete on public.meetings for each row execute function public.meetings_g_gone();

-- the Edge Function, after Google took a meeting: keep the event id; "done" only if nothing changed meanwhile
create or replace function public.g_mark(p_id uuid, p_event text, p_rev integer) returns void
language sql security definer set search_path = public, pg_temp as $$
  update meetings set g_event = p_event, g_dirty = (g_rev <> p_rev) where id = p_id;
$$;
revoke all on function public.g_mark(uuid, text, integer) from anon, authenticated, public;
grant execute on function public.g_mark(uuid, text, integer) to service_role;
grant select, delete on public.g_deletes to service_role;

-- ───────────── status for the app: the address, and what is connected ─────────────
create or replace function public.mail_status() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  return (select jsonb_build_object('email', email, 'connected_at', connected_at,
            'mail', scopes is null or scopes like '%gmail.send%',
            'calendar', coalesce(scopes like '%auth/calendar%', false)) from mail_account where id = 1);
end $$;
