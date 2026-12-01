-- 021: an optional extra phone on a contact (shared by leads and owners): work, home or a second mobile.
-- Additive only: one new column and one new function; apply_deal_extras gains the phone2 block, the rest is as in 018.
-- An older app does not send "phone2", so a stored one is kept.

alter table public.contacts add column if not exists phone2 text;

-- null for empty; otherwise a valid Israeli number in local form, or an error
create or replace function public.normalize_any_phone(raw text) returns text
language plpgsql immutable as $$
declare d text := regexp_replace(coalesce(raw, ''), '\D', '', 'g');
begin
  if d = '' then return null; end if;
  if d ~ '^00972' then d := substr(d, 6); elsif d ~ '^972' then d := substr(d, 4); end if;
  if d !~ '^0' then d := '0' || d; end if;
  if d ~ '^0[57][0-9]{8}$' then return substr(d, 1, 3) || '-' || substr(d, 4); end if;
  if d ~ '^0[23489][0-9]{7}$' then return substr(d, 1, 2) || '-' || substr(d, 3); end if;
  raise exception 'הטלפון הנוסף לא נראה תקין' using errcode = '22023';
end $$;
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
