-- Prime Location CRM – migration 032 (2026-12-28). Run AFTER 031. Safe to run twice.
-- Leads from a Meta (Facebook / Instagram) form: Make → Edge Function "lead-intake" → campaign_lead_intake() → a draft lead.
-- Additive: one table, one function only the server may call, one trigger. Nothing is changed or deleted by running it.
begin;

-- one row per Meta lead. meta_lead_id stays after Leah deletes the draft, so a retry never brings a deleted lead back.
create table if not exists public.campaign_leads (
  id           uuid primary key default gen_random_uuid(),
  meta_lead_id text not null unique check (meta_lead_id ~ '^[0-9A-Za-z_.:-]{1,100}$'),
  contact_id   uuid references public.contacts(id) on delete set null,
  lead_deal_id uuid references public.lead_deals(id) on delete set null,
  campaign     text,
  form_name    text,
  name         text,
  phone_raw    text,                                                     -- as it was typed
  email        text,
  answers      jsonb not null default '[]' check (jsonb_typeof(answers) = 'array'),   -- every field of the form: [{q, a}]
  review       text check (review in ('missing', 'invalid', 'landline')),   -- no usable mobile
  meta_at      timestamptz,
  received_at  timestamptz not null default now()
);
create index if not exists campaign_leads_deal on public.campaign_leads (lead_deal_id);
alter table public.campaign_leads enable row level security;
revoke all on public.campaign_leads from anon, public, authenticated;
grant select on public.campaign_leads to authenticated;
drop policy if exists member_read on public.campaign_leads;
create policy member_read on public.campaign_leads for select to authenticated using (public.is_member());

-- the bell and a row in "היום"
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in ('signing_sent', 'signing_signed', 'campaign_lead'));
alter table public.today_marks drop constraint if exists today_marks_key_check;
alter table public.today_marks add constraint today_marks_key_check
  check (key ~ '^(fu|bday|deadline|excl|sign|match|share|nocontact|newlead):[0-9a-f:|.-]{1,200}$');

-- a deleted lead leaves only its Meta id: the personal details and the bell line go with it
create or replace function public.campaign_lead_scrub() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update campaign_leads set contact_id = null, lead_deal_id = null, name = null, phone_raw = null, email = null, answers = '[]' where lead_deal_id = old.id;
  if found then delete from notifications where type = 'campaign_lead' and link = '#/m/lead/' || old.id; end if;
  return old;
end $$;
drop trigger if exists campaign_lead_scrub on public.lead_deals;
create trigger campaign_lead_scrub before delete on public.lead_deals for each row execute function public.campaign_lead_scrub();

-- p = { lead_id, at?, campaign?, form?, name?, company?, phone? (cleaned), phone_raw?, email?, email_raw?, answers: [{q, a}] (all), extra: [{q, a}] (no field of their own) }
-- A known mobile: a new draft on that client, whose details stay as they are (what differs goes to the draft's notes).
create or replace function public.campaign_lead_intake(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_meta text := btrim(coalesce(p->>'lead_id', '')); v_row uuid; v_review text; v_phone text; v_p2 text; v_c uuid; v_known contacts; v_d uuid; v_src uuid;
  v_name text := nullif(left(btrim(coalesce(p->>'name', '')), 120), ''); v_co text := nullif(left(btrim(coalesce(p->>'company', '')), 120), '');
  v_mail text := nullif(left(lower(btrim(coalesce(p->>'email', ''))), 320), ''); v_mraw text := nullif(left(btrim(coalesce(p->>'email_raw', '')), 320), '');
  v_raw text := nullif(left(btrim(coalesce(p->>'phone_raw', '')), 100), ''); v_camp text := nullif(left(btrim(coalesce(p->>'campaign', '')), 200), '');
  v_form text := nullif(left(btrim(coalesce(p->>'form', '')), 200), ''); v_at timestamptz; v_notes text; v_is_new boolean := true;
begin
  if v_meta !~ '^[0-9A-Za-z_.:-]{1,100}$' or jsonb_typeof(coalesce(p->'answers', '[]')) <> 'array' or jsonb_typeof(coalesce(p->'extra', '[]')) <> 'array' then
    raise exception 'bad request' using errcode = '22023'; end if;
  begin v_at := (p->>'at')::timestamptz; exception when others then v_at := null; end;
  if v_at > now() + interval '1 day' or v_at < now() - interval '180 days' then v_at := null; end if;

  -- the unique id decides: a second delivery (also at the same moment) waits here, then finds the first
  insert into campaign_leads (meta_lead_id, campaign, form_name, name, phone_raw, email, answers, meta_at)
  values (v_meta, v_camp, v_form, v_name, v_raw, coalesce(v_mail, v_mraw), coalesce(p->'answers', '[]'), v_at)
  on conflict (meta_lead_id) do nothing returning id into v_row;
  if v_row is null then
    return jsonb_build_object('status', 'exists', 'review', (select review from campaign_leads where meta_lead_id = v_meta)); end if;

  begin v_phone := normalize_phone(p->>'phone'); exception when sqlstate '22023' then v_phone := null; end;
  if v_phone is null then
    begin v_p2 := normalize_any_phone(p->>'phone'); exception when sqlstate '22023' then v_p2 := null; end;
    v_review := case when v_p2 is not null then 'landline' when v_raw is null then 'missing' else 'invalid' end;
  end if;

  select id into v_src from option_lists where list_key = 'lead_source' and btrim(value) = 'פייסבוק' order by hidden, sort limit 1;
  if v_src is null then
    insert into option_lists (list_key, value, sort) values ('lead_source', 'פייסבוק', (select coalesce(max(sort), 0) + 10 from option_lists where list_key = 'lead_source'))
    on conflict (list_key, value) do update set value = excluded.value returning id into v_src;
  end if;

  -- a known number: the client's mobile, or the extra phone of exactly one client (several people on one office line: a new client)
  if coalesce(v_phone, v_p2) is not null then
    perform pg_advisory_xact_lock(hashtext('campaign_phone:' || coalesce(v_phone, v_p2)));   -- two leads with one number at the same moment
    select id into v_c from contacts where phone = v_phone;
    if v_c is null then
      select (array_agg(id))[1] into v_c from contacts where phone2 = coalesce(v_phone, v_p2) having count(*) = 1; end if;
  end if;
  if v_c is null then
    insert into contacts (phone, phone2, name, entity_type, company_name, email, lead_source_id)
    values (v_phone, v_p2, coalesce(v_name, v_co, 'ללא שם'), case when v_co is not null then 'company' else 'private' end, v_co, v_mail, v_src)
    on conflict (phone) do nothing returning id into v_c;
    if v_c is null then select id into v_c from contacts where phone = v_phone; v_is_new := false; end if;   -- added in the app a moment ago
  else v_is_new := false; end if;
  if not v_is_new then select * into v_known from contacts where id = v_c; end if;

  select nullif(string_agg(t, E'\n' order by n), '') into v_notes from (
    select 0 n, 'שם בטופס: ' || v_name t where not v_is_new and v_name is not null and lower(v_name) <> lower(btrim(v_known.name))
    union all select 1, 'חברה בטופס: ' || v_co where not v_is_new and v_co is not null and lower(v_co) is distinct from lower(btrim(v_known.company_name))
    union all select 2, 'מייל בטופס: ' || coalesce(v_mail, v_mraw) where (not v_is_new and v_mail is not null and v_mail is distinct from lower(v_known.email)) or (v_mail is null and v_mraw is not null)
    union all select 3, 'טלפון שהוקלד: ' || v_raw where v_review = 'invalid'
    union all select 10 + e.ord, left(e.x->>'q', 300) || case when e.x->>'q' ~ '[?:]\s*$' then ' ' else ': ' end || left(e.x->>'a', 2000)
      from jsonb_array_elements(coalesce(p->'extra', '[]')) with ordinality e(x, ord) where nullif(btrim(e.x->>'a'), '') is not null) s;

  insert into lead_deals (contact_id, is_draft, notes, lead_date)
  values (v_c, true, left(v_notes, 8000), (coalesce(v_at, now()) at time zone 'Asia/Jerusalem')::date) returning id into v_d;
  update campaign_leads set contact_id = v_c, lead_deal_id = v_d, review = v_review where id = v_row;
  insert into notifications (type, title, body, link)
  values ('campaign_lead', 'ליד חדש מפייסבוק: ' || coalesce(v_name, v_co, 'ללא שם'), v_camp, '#/m/lead/' || v_d);
  return jsonb_build_object('status', case when v_is_new then 'created' else 'attached' end, 'review', v_review);
end $$;

-- only the server (the Edge Function) may add a lead: not the app's users and not the public key
revoke execute on function public.campaign_lead_intake(jsonb), public.campaign_lead_scrub() from public, anon, authenticated;
grant execute on function public.campaign_lead_intake(jsonb) to service_role;

commit;