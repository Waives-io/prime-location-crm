-- Prime Location CRM – migration 031 (2026-12-28). Run AFTER 030. Safe to run twice.
-- A client can be saved without a mobile when "טלפון נוסף" is filled (a company with a landline).
-- One function changes (026's upsert_contact); nothing is deleted. Run BEFORE the app push; the app before it works as usual.
begin;

create or replace function public.upsert_contact(c jsonb) returns uuid
language plpgsql set search_path = public as $$
declare v_id uuid; v_type text := coalesce(nullif(c->>'entity_type', ''), 'private'); v_legacy boolean := not (c ? 'v');
  v_phone text; v_own uuid := nullif(c->>'id', '')::uuid;
begin
  if nullif(btrim(coalesce(c->>'phone', '')), '') is null then
    if v_own is not null and exists (select 1 from contacts where id = v_own and phone is null) then null;   -- 026: edited by its id
    elsif v_own is not null and coalesce((c->>'no_mobile')::boolean, false) and normalize_any_phone(c->>'phone2') is not null then
      -- 031: only a landline. The mobile is taken off this client, or a new client is added with the id the form made (a retry finds it)
      insert into contacts (id, phone, name, entity_type, company_name, phone2)
      values (v_own, null, btrim(c->>'name'), v_type, case when v_type = 'company' then nullif(btrim(c->>'company_name'), '') end, normalize_any_phone(c->>'phone2'))
      on conflict (id) do update set phone = null, phone2 = excluded.phone2 where coalesce((c->>'remove_mobile')::boolean, false);
      -- a form opened before a mobile was added on another device never erases it
      if not found then raise exception 'נוסף ללקוח נייד בינתיים. פתחי את הכרטיס מחדש' using errcode = '22023'; end if;
    else
      raise exception 'מספר נייד צריך להכיל 10 ספרות ולהתחיל ב-05' using errcode = '22023';
    end if;
  else
    v_phone := normalize_phone(c->>'phone');
    if v_own is not null and exists (select 1 from contacts where id = v_own and phone is null)
       and not exists (select 1 from contacts where phone = v_phone) then
      update contacts set phone = v_phone where id = v_own;   -- the mobile is added to the same client
    else
      v_own := null;   -- the usual path below
    end if;
  end if;
  if v_own is not null then
    update contacts set name = btrim(c->>'name'), entity_type = v_type,
      company_name = case when v_type = 'company' then nullif(btrim(c->>'company_name'), '') end,
      company_number = case when v_type <> 'company' then null when c ? 'company_number' then nullif(btrim(c->>'company_number'), '') else company_number end,
      broker_license = case when v_type <> 'broker' then null when c ? 'broker_license' then nullif(btrim(c->>'broker_license'), '') else broker_license end
    where id = v_own;
    return v_own;
  end if;
  if v_legacy and exists (select 1 from contacts where phone = v_phone and entity_type = 'broker') then
    v_type := 'broker';
  end if;
  insert into contacts (phone, name, entity_type, company_name, company_number, broker_license)
  values (v_phone, btrim(c->>'name'), v_type,
          case when v_type = 'company' then nullif(btrim(c->>'company_name'), '') end,
          case when v_type = 'company' then nullif(btrim(c->>'company_number'), '') end,
          case when v_type = 'broker' then nullif(btrim(c->>'broker_license'), '') end)
  on conflict (phone) do update set
    name = excluded.name, entity_type = excluded.entity_type, company_name = excluded.company_name,
    company_number = case when c ? 'company_number' or excluded.entity_type <> 'company' then excluded.company_number else contacts.company_number end,
    broker_license = case when excluded.entity_type <> 'broker' then null
                          when c ? 'broker_license' then excluded.broker_license else contacts.broker_license end
  returning id into v_id;
  return v_id;
end $$;

commit;
