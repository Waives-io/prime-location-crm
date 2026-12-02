-- 025: Google Calendar sync made safe against duplicates (after the review of 024).
--   • every meeting has a FIXED Google event id ("plm" + its id): a retry can never create a second copy;
--   • a cancelled meeting always queues that id for removal (also when its first copy was still on the way);
--   • "ביטול" of a cancel takes it out of the queue again;
--   • connecting Google (again, or another account) copies all future meetings once more.
-- Additive only, nothing is deleted. Safe to run twice. Run AFTER 024.

create or replace function public.g_event_id(p uuid) returns text
language sql immutable set search_path = public, pg_temp as $$ select 'plm' || replace(p::text, '-', '') $$;

create or replace function public.meetings_g_gone() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into g_deletes (event_id) values (g_event_id(old.id)) on conflict do nothing;
  if old.g_event is not null and old.g_event <> g_event_id(old.id) then
    insert into g_deletes (event_id) values (old.g_event) on conflict do nothing;
  end if;
  return old;
end $$;

create or replace function public.meetings_g_back() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from g_deletes where event_id = g_event_id(new.id);
  return new;
end $$;
drop trigger if exists meetings_g_back on public.meetings;
create trigger meetings_g_back after insert on public.meetings for each row execute function public.meetings_g_back();

-- the Edge Function, after Google gave the calendar permission: everything from today on goes to Google (again)
create or replace function public.g_reset() returns void
language sql security definer set search_path = public, pg_temp as $$
  update meetings set g_dirty = true where date >= (now() at time zone 'Asia/Jerusalem')::date;
$$;
revoke all on function public.g_reset() from anon, authenticated, public;
grant execute on function public.g_reset() to service_role;
