-- Prime Location CRM – migration 028 (Leah's round of 2026-12-17, stages 2 + 3). Run AFTER 027. Safe to run twice.
-- Additive: nothing is deleted, and agreements sent before 028 keep their wording.
--  • A property can be for sale AND for rent (deal_kind 'both'): the sale price in asking_price, the monthly rent in asking_rent.
--  • The owner agreement on such a property has two fees: % of the price if sold (fee_sale), months of rent if rented (fee_rent).
--  • "החתמת מתעניין" on several properties at once: ONE document, ONE signature. items = the properties, in the order picked.
--    The lead's fee: one % for the properties for sale, one number of months for the properties for rent (fee_sale / fee_rent).
-- All in one transaction: if anything fails, nothing changes.
begin;

-- ── 1. the property: sale, rent, or both ──
alter table public.owner_deals add column if not exists asking_rent numeric;
do $$ declare c record; begin
  -- the old "deal_kind in (rent, sale)" and "AI price only for a sale" checks (their names differ between databases)
  for c in select conname from pg_constraint
           where conrelid = 'public.owner_deals'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%deal_kind%'
             and (pg_get_constraintdef(oid) ilike '%''rent''%' or pg_get_constraintdef(oid) ilike '%ai_price_per_sqm%') loop
    execute format('alter table public.owner_deals drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.owner_deals drop constraint if exists owner_deals_kind_check, drop constraint if exists owner_deals_ai_kind_check,
  drop constraint if exists owner_deals_asking_rent_check;   -- 028's own three (a second run)
alter table public.owner_deals add constraint owner_deals_kind_check check (deal_kind is null or deal_kind in ('rent', 'sale', 'both'));
alter table public.owner_deals add constraint owner_deals_ai_kind_check check (ai_price_per_sqm is null or deal_kind in ('sale', 'both'));
alter table public.owner_deals add constraint owner_deals_asking_rent_check check (asking_rent is null or (asking_rent > 0 and deal_kind = 'both'));

-- saving a property (011's function + asking_rent). An app from before 028 cannot show "both": it sends no asking_rent
-- and an empty kind, so the stored kind, rent price and rented state are kept.
create or replace function public.save_owner_deal(p jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_contact uuid;
  v_id      uuid := coalesce(nullif(p->>'id', '')::uuid, gen_random_uuid());
  v_kind    text := nullif(p->>'deal_kind', '');
  v_rented  boolean := nullif(p->>'is_rented', '')::boolean;
  o         owner_deals;
  v_keep    boolean := false;
  v_rent    numeric;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  select * into o from owner_deals where id = v_id;
  if found and o.deal_kind = 'both' and v_kind is null and not (p ? 'asking_rent') then v_keep := true; v_kind := 'both'; end if;
  if v_kind = 'both' then v_rent := case when p ? 'asking_rent' then nullif(p->>'asking_rent', '')::numeric else o.asking_rent end; end if;
  v_contact := upsert_contact(p->'contact');
  insert into owner_deals (id, contact_id, purpose_id, built_sqm, plot_sqm, lat, lng, address, description, notes,
                           deal_kind, asking_price, asking_rent, is_rented, monthly_rent, ai_price_per_sqm, custom)
  values (v_id, v_contact, opt_or_null(p->>'purpose_id', 'owner_purpose'),
          nullif(p->>'built_sqm', '')::numeric, nullif(p->>'plot_sqm', '')::numeric,
          nullif(p->>'lat', '')::float8, nullif(p->>'lng', '')::float8,
          nullif(btrim(coalesce(p->>'address', '')), ''), nullif(btrim(coalesce(p->>'description', '')), ''),
          nullif(btrim(coalesce(p->>'notes', '')), ''),
          v_kind, nullif(p->>'asking_price', '')::numeric, v_rent, v_rented,
          case when v_rented then nullif(p->>'monthly_rent', '')::numeric end,
          case when v_kind in ('sale', 'both') then nullif(p->>'ai_price_per_sqm', '')::numeric end,
          coalesce(p->'custom', '{}'::jsonb))
  on conflict (id) do update set
    contact_id = excluded.contact_id, purpose_id = excluded.purpose_id, built_sqm = excluded.built_sqm,
    plot_sqm = excluded.plot_sqm, lat = excluded.lat, lng = excluded.lng, address = excluded.address,
    description = excluded.description,
    notes = case when p ? 'notes' then excluded.notes else owner_deals.notes end,
    deal_kind = excluded.deal_kind, asking_price = excluded.asking_price, asking_rent = excluded.asking_rent,
    -- an older app (no "v") always sends empty rent fields for a sale: keep what the new app stored
    is_rented = case when v_keep or (not (p ? 'v') and excluded.deal_kind = 'sale') then owner_deals.is_rented else excluded.is_rented end,
    monthly_rent = case when v_keep or (not (p ? 'v') and excluded.deal_kind = 'sale') then owner_deals.monthly_rent else excluded.monthly_rent end,
    ai_price_per_sqm = excluded.ai_price_per_sqm, custom = excluded.custom;
  perform apply_deal_extras('owner', v_id, v_contact, p);
  return jsonb_build_object('id', v_id, 'contact_id', v_contact);
end $$;
revoke execute on function public.save_owner_deal(jsonb) from public, anon;
grant execute on function public.save_owner_deal(jsonb) to authenticated;

-- ── 2. agreements: fees and the list of properties ──
alter table public.signing_requests add column if not exists fee_sale numeric;   -- % of the price (a lead's order, an owner's "both")
alter table public.signing_requests add column if not exists fee_rent numeric;   -- months of rent
alter table public.signing_requests add column if not exists items jsonb;        -- a lead's order on several properties:
                                                                                 -- [{owner_deal_id, address, teaser}], null = one property
alter table public.signing_requests drop constraint if exists signing_requests_fee2_check;
alter table public.signing_requests add constraint signing_requests_fee2_check check (
  (fee_sale is null or (fee_sale > 0 and fee_sale <= 100)) and (fee_rent is null or (fee_rent > 0 and fee_rent <= 12)));
alter table public.signing_requests drop constraint if exists signing_requests_items_check;
alter table public.signing_requests add constraint signing_requests_items_check check (
  items is null or (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 2 and 20));

-- the lead's order, version 2: version 1 word for word, with two places filled per agreement:
--  {{props}}    one property: "הנכס שפרטיו מפורטים לעיל (להלן: "הנכס")" (as before) · several: each one of them is "הנכס"
--  {{fee_line}} the fee Leah fills (was fixed: 2% / 1 month)
insert into public.agreement_templates (kind, version, title, body, broker_name, broker_license, office_name, is_active)
select 'client_order', 2, t.title,
       replace(replace(t.body,
         'של הנכס שפרטיו מפורטים לעיל (להלן: "הנכס")', 'של {{props}}'),
         'בקניה: סך של 2% [מהמחיר הכולל של הנכס]. בהשכרה: סך של 1 חודשי שכירות', '{{fee_line}}'),
       t.broker_name, t.broker_license, t.office_name, false
from public.agreement_templates t where t.kind = 'client_order' and t.version = 1
on conflict (kind, version) do nothing;
do $$ begin
  if not exists (select 1 from agreement_templates where kind = 'client_order' and version = 2
                 and position('{{props}}' in body) > 0 and position('{{fee_line}}' in body) > 0) then
    raise exception '028: the order''s wording was not found as expected. Nothing was changed.';
  end if;
end $$;
-- version 2 becomes the active one (one active per kind: first the old one off, then the new one on)
update public.agreement_templates set is_active = false where kind = 'client_order' and version <> 2 and is_active;
update public.agreement_templates set is_active = true where kind = 'client_order' and version = 2 and not is_active;

-- the lead's wording: one property or several, and the fee lines for the kinds in it
-- (a property without a deal type, or an order from an app that sends no fee: both lines, 2% / 1 month, as version 1)
create or replace function public.client_text(p text, r public.signing_requests) returns text
language sql stable set search_path = public as $$
  with k as (
    select coalesce(jsonb_array_length(r.items), 1) as n,
           array(select coalesce(x->'teaser'->>'deal_kind', '')
                 from jsonb_array_elements(coalesce(r.items, jsonb_build_array(jsonb_build_object('teaser', r.teaser_snapshot)))) x) as kinds)
  select replace(replace(coalesce(p, ''),
    '{{props}}', case when n > 1 then 'כל אחד מהנכסים שפרטיהם מפורטים לעיל (כל אחד מהם יקרא להלן: "הנכס")'
                      else 'הנכס שפרטיו מפורטים לעיל (להלן: "הנכס")' end),
    '{{fee_line}}', concat_ws(' ',
      case when kinds && array['sale', 'both', ''] then 'בקניה: סך של ' || trim_scale(coalesce(r.fee_sale, 2))::text || '% מהמחיר הכולל של הנכס.' end,
      case when kinds && array['rent', 'both', ''] then 'בהשכרה: סך של '
        || case when coalesce(r.fee_rent, 1) = 1 then 'חודש שכירות אחד' else trim_scale(r.fee_rent)::text || ' חודשי שכירות' end || '.' end))
  from k
$$;

-- the owner's wording (020's function): a property for sale AND rent reads "מכירה או השכרה", with two fee lines
create or replace function public.owner_text(p text, r public.signing_requests) returns text
language sql stable set search_path = public as $$
  with v as (select coalesce(r.teaser_snapshot->>'deal_kind', '') as k,
                    (coalesce(r.signed_at, now()) at time zone 'Asia/Jerusalem')::date as d,
                    coalesce(trim_scale(r.fee_value)::text, '') as fee),
       w as (select v.*, k = 'sale' as sale, k = 'both' as two, coalesce(r.excl_start, v.d) as s, coalesce(nullif(r.excl_months, 0), 3) as m,
                    case when r.excl_months = 0 then split_part(coalesce(p, ''), E'\n## ', 1) else coalesce(p, '') end as t
             from v)
  select replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(t,
    'לתקופה מיום {{order_date}}', 'לתקופה מיום ' || to_char(s, 'DD/MM/YYYY')),
    '{{deal_l}}', case when two then 'למכירת או להשכרת' when sale then 'למכירת' else 'להשכרת' end),
    '{{deal_n}}', case when two then 'מכירה או השכרה' when sale then 'מכירה' else 'השכרה' end),
    '{{deal_c}}', case when two then 'מכירת או השכרת' when sale then 'מכירת' else 'השכרת' end),
    '{{buyers}}', case when two then 'קונים או שוכרים' when sale then 'קונים' else 'שוכרים' end),
    '{{buyer}}', case when two then 'הקונה או השוכר' when sale then 'הקונה' else 'השוכר' end),
    '{{fee_line}}', case when two then 'במכירה: סך של ' || trim_scale(coalesce(r.fee_sale, r.fee_value))::text || '% מהמחיר הכולל של הנכס' || E'\n'
                                     || case when r.fee_rent = 1 then 'בהשכרה: סך של חודש שכירות אחד' else 'בהשכרה: סך של ' || coalesce(trim_scale(r.fee_rent)::text, '') || ' חודשי שכירות' end
                         when sale then 'במכירה: סך של ' || fee || '% מהמחיר הכולל של הנכס'
                         when r.fee_value = 1 then 'בהשכרה: סך של חודש שכירות אחד'
                         else 'בהשכרה: סך של ' || fee || ' חודשי שכירות' end),
    '{{agreement_no}}', r.agreement_no::text),
    '{{order_date}}', to_char(d, 'DD/MM/YYYY')),
    '{{excl_end}}', to_char((s + make_interval(months => m))::date, 'DD/MM/YYYY'))
  from w
$$;

create or replace function public.signing_body(r public.signing_requests, t public.agreement_templates) returns text
language sql stable set search_path = public as $$
  select case when r.kind = 'owner_order' then owner_text(t.body, r)
              when r.kind = 'client_order' then client_text(t.body, r)
              else replace(t.body, '{{split}}',
    case r.coop_type when 'shared' then 'קופה משותפת' when 'each_side' then 'כל אחד מהצד שלו' when 'referral' then 'הפניה' else '' end
    || case when nullif(btrim(coalesce(r.coop_notes, '')), '') is not null then E'\nהערות (אחוזים): ' || btrim(r.coop_notes) else '' end) end
$$;

-- one property as the lead sees it before signing (never the address) + its address for after
create or replace function public.signing_item(d public.owner_deals) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('owner_deal_id', d.id, 'address', d.address,
    'teaser', jsonb_build_object('purpose', coalesce(owner_purposes_text(d.id), (select value from option_lists where id = d.purpose_id)),
      'built_sqm', d.built_sqm, 'plot_sqm', d.plot_sqm, 'deal_kind', d.deal_kind,
      'sale_price', case when d.deal_kind in ('sale', 'both') then d.asking_price end,
      'monthly_rent', case d.deal_kind when 'rent' then d.asking_price when 'both' then d.asking_rent end))
$$;

-- ── 3. creating: a wrapper around 020's function (its checks stay where they are) ──
--  owner_order on a "both" property: fee_sale + fee_rent (and price / rent_price); other properties: fee_value, as before
--  client_order from a lead's card: owner_deal_ids [..] (1-20, all active) + lead_id + fee_sale / fee_rent for the kinds in it
--  client_order from a property's card (owner_deal_id): as before, plus the fee when the app sends it
do $$ begin
  if to_regprocedure('public.signing_create_020(jsonb)') is null then
    alter function public.signing_create(jsonb) rename to signing_create_020; end if;
end $$;
revoke execute on function public.signing_create_020(jsonb) from public, anon, authenticated;
create or replace function public.signing_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_kind text := coalesce(nullif(p->>'kind', ''), 'client_order');
  d owner_deals; v_res jsonb; v_id uuid; v_ids uuid[]; v_items jsonb := '[]'::jsonb; v_fs numeric; v_fr numeric; v_rent numeric;
  v_sale boolean := false; v_rentk boolean := false; i int;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if coalesce(p->>'fee_sale', '') !~ '^(\d+(\.\d+)?)?$' or coalesce(p->>'fee_rent', '') !~ '^(\d+(\.\d+)?)?$' then
    raise exception 'דמי תיווך: מספר בלבד' using errcode = '22023'; end if;
  v_fs := nullif(p->>'fee_sale', '')::numeric; v_fr := nullif(p->>'fee_rent', '')::numeric;
  if v_fs is not null and (v_fs <= 0 or v_fs > 100) then raise exception 'דמי תיווך במכירה: אחוז עד 100' using errcode = '22023'; end if;
  if v_fr is not null and (v_fr <= 0 or v_fr > 12) then raise exception 'דמי תיווך בהשכרה: עד 12 חודשי שכירות' using errcode = '22023'; end if;

  if v_kind = 'owner_order' then
    select * into d from owner_deals where id = (p->>'owner_deal_id')::uuid;
    if not found or d.deal_kind is distinct from 'both' then return signing_create_020(p); end if;
    if v_fs is null or v_fr is null then raise exception 'יש למלא דמי תיווך למכירה ולהשכרה' using errcode = '22023'; end if;
    v_rent := coalesce(nullif(p->>'rent_price', '')::numeric, d.asking_rent);
    if v_rent is null or v_rent <= 0 then raise exception 'יש למלא מחיר שכירות מבוקש' using errcode = '22023'; end if;
    v_res := signing_create_020(p || jsonb_build_object('fee_value', v_fs));
    update signing_requests set fee_sale = v_fs, fee_rent = v_fr,
      teaser_snapshot = teaser_snapshot || jsonb_build_object('sale_price', coalesce(nullif(p->>'price', '')::numeric, d.asking_price), 'monthly_rent', v_rent)
    where id = (v_res->>'id')::uuid;
    return v_res;
  end if;

  if v_kind <> 'client_order' then return signing_create_020(p); end if;

  if jsonb_typeof(p->'owner_deal_ids') = 'array' then          -- from the lead's card: one document for all the ticked properties
    select array_agg(x::uuid order by n) into v_ids from jsonb_array_elements_text(p->'owner_deal_ids') with ordinality t(x, n);
    if coalesce(cardinality(v_ids), 0) = 0 then raise exception 'יש לבחור לפחות נכס אחד' using errcode = '22023'; end if;
    if cardinality(v_ids) > 20 then raise exception 'עד 20 נכסים בהזמנה אחת' using errcode = '22023'; end if;
    if (select count(distinct x) from unnest(v_ids) x) <> cardinality(v_ids) then raise exception 'נכס מופיע פעמיים' using errcode = '22023'; end if;
    if nullif(p->>'lead_id', '') is null then raise exception 'המתעניין לא נמצא' using errcode = '22023'; end if;
  else
    v_ids := array[(p->>'owner_deal_id')::uuid];
  end if;
  for i in 1 .. cardinality(v_ids) loop
    select * into d from owner_deals where id = v_ids[i];
    if not found then raise exception 'הנכס לא נמצא'; end if;
    if p ? 'owner_deal_ids' and d.status <> 'active' then raise exception 'אחד הנכסים כבר לא פעיל. רעני את המסך ונסי שוב.' using errcode = '22023'; end if;
    -- what the lead sees before signing (the purpose text) never holds a part of the address (as 014 checks for one property)
    if exists (select 1 from unnest(address_parts(d.address)) a where position(lower(a) in lower(coalesce(signing_item(d)->'teaser'->>'purpose', ''))) > 0) then
      raise exception 'ייעוד הנכס מכיל את הכתובת. יש לתקן את הייעוד בכרטיס הנכס.' using errcode = '22023'; end if;
    v_sale := v_sale or d.deal_kind is null or d.deal_kind in ('sale', 'both');
    v_rentk := v_rentk or d.deal_kind is null or d.deal_kind in ('rent', 'both');
    v_items := v_items || jsonb_build_array(signing_item(d));
  end loop;
  if p ? 'owner_deal_ids' then                                    -- the new sheet always sends the fee of each kind in it
    if v_sale and v_fs is null then raise exception 'יש למלא דמי תיווך לנכסים למכירה' using errcode = '22023'; end if;
    if v_rentk and v_fr is null then raise exception 'יש למלא דמי תיווך לנכסים להשכרה' using errcode = '22023'; end if;
    v_res := signing_create_020(jsonb_build_object('kind', 'client_order', 'owner_deal_id', v_ids[1], 'lead_id', p->>'lead_id'));
  else
    v_res := signing_create_020(p);
  end if;
  v_id := (v_res->>'id')::uuid;
  update signing_requests set
    items = case when cardinality(v_ids) > 1 then v_items end,
    fee_sale = case when v_sale then v_fs end, fee_rent = case when v_rentk then v_fr end,
    -- the first property's prices (a "both" property has the two of them); the text Leah typed stays
    teaser_snapshot = teaser_snapshot || jsonb_build_object('sale_price', v_items->0->'teaser'->'sale_price', 'monthly_rent', v_items->0->'teaser'->'monthly_rent')
  where id = v_id;
  if cardinality(v_ids) > 1 then   -- the "sent" notification points to the lead (several properties)
    update notifications set link = '#/m/lead/' || (select lead_deal_id from signing_requests where id = v_id),
      body = concat_ws(' · ', 'הזמנת שירותי תיווך ' || (v_res->>'agreement_no'), cardinality(v_ids) || ' נכסים')
    where signing_request_id = v_id and type = 'signing_sent';
  end if;
  return v_res;
end $$;
revoke execute on function public.signing_create(jsonb) from public, anon;
grant execute on function public.signing_create(jsonb) to authenticated;

-- ── 4. the public side (service role only): the list of properties, addresses only after the signature ──
do $$ begin
  if to_regprocedure('public.signing_public_get_015(text)') is null then
    alter function public.signing_public_get(text) rename to signing_public_get_015; end if;
  if to_regprocedure('public.signing_public_complete_014(jsonb)') is null then
    alter function public.signing_public_complete(jsonb) rename to signing_public_complete_014; end if;
end $$;
create or replace function public.signing_public_get(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v jsonb; v_items jsonb;
begin
  v := signing_public_get_015(p_token);
  if v->>'state' in ('open', 'signed') then
    select items into v_items from signing_requests where token = p_token;
    if v_items is not null then
      v := v || jsonb_build_object('items', case when v->>'state' = 'signed' then v_items
        else (select jsonb_agg(x - 'address' order by n) from jsonb_array_elements(v_items) with ordinality t(x, n)) end);
    end if;
  end if;
  return v;
end $$;
create or replace function public.signing_public_complete(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v jsonb; r signing_requests;
begin
  v := signing_public_complete_014(p);
  if v->>'state' = 'signed' then
    select * into r from signing_requests where id = (p->>'id')::uuid;
    if r.items is not null then
      update notifications set link = '#/m/lead/' || r.lead_deal_id,
        body = concat_ws(' · ', 'הסכם ' || r.agreement_no, jsonb_array_length(r.items) || ' נכסים', 'נשלח ל' || (select name from contacts where id = r.contact_id))
      where signing_request_id = r.id and type = 'signing_signed';
      v := v || jsonb_build_object('items', r.items);
    end if;
  end if;
  return v;
end $$;

-- ── 5. sharing a "both" property: its rent too ──
create or replace function public.share_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; v_purp text; d owner_deals;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  r := share_create_014(p);
  v_purp := owner_purposes_text((p->>'owner_deal_id')::uuid);
  if v_purp is not null then
    update property_shares set snapshot = jsonb_set(snapshot, '{purpose}', to_jsonb(v_purp)) where id = (r->>'id')::uuid;
  end if;
  select * into d from owner_deals where id = (p->>'owner_deal_id')::uuid;
  if d.deal_kind = 'both' then
    update property_shares set snapshot = snapshot || jsonb_build_object('rent_price', d.asking_rent) where id = (r->>'id')::uuid;
  end if;
  return r;
end $$;
revoke execute on function public.share_create(jsonb) from public, anon;
grant execute on function public.share_create(jsonb) to authenticated;

-- ── grants ──
revoke execute on function public.client_text(text, public.signing_requests), public.signing_item(public.owner_deals),
  public.signing_public_get(text), public.signing_public_complete(jsonb),
  public.signing_public_get_015(text), public.signing_public_complete_014(jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.signing_public_get(text), public.signing_public_complete(jsonb),
      public.signing_public_get_015(text), public.signing_public_complete_014(jsonb),
      public.client_text(text, public.signing_requests), public.signing_body(public.signing_requests, public.agreement_templates),
      public.owner_text(text, public.signing_requests) to service_role;
  end if;
end $$;

commit;
