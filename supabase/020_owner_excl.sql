-- Prime Location CRM – migration 020. Run AFTER 019. Safe to run twice. Additive: nothing is deleted.
--  "החתמת בעלים" gets a choice:
--   • "תיווך"              → only the brokerage order (page 1), no exclusivity part
--   • "תיווך + בלעדיות"    → exclusivity for 3, 6 or 9 months from a start date Leah picks (today or later)
--  Agreements sent before 020 (both columns empty) keep their wording: exclusivity for 3 months from the signing date.

alter table public.signing_requests add column if not exists excl_months int;   -- 0 = brokerage only · 3 / 6 / 9 · null = before 020
alter table public.signing_requests add column if not exists excl_start date;   -- first day of the exclusivity (null = the signing date)
alter table public.signing_requests drop constraint if exists signing_requests_excl_check;
alter table public.signing_requests add constraint signing_requests_excl_check check (
  (excl_months is null and excl_start is null)
  or (kind = 'owner_order' and excl_months = 0 and excl_start is null)
  or (kind = 'owner_order' and excl_months in (3, 6, 9) and excl_start is not null));

-- the owner wording: as in 015, plus the chosen exclusivity period, or no exclusivity part at all
create or replace function public.owner_text(p text, r public.signing_requests) returns text
language sql stable set search_path = public as $$
  with v as (select coalesce(r.teaser_snapshot->>'deal_kind', '') = 'sale' as sale,
                    (coalesce(r.signed_at, now()) at time zone 'Asia/Jerusalem')::date as d,
                    coalesce(trim_scale(r.fee_value)::text, '') as fee),
       w as (select v.*, coalesce(r.excl_start, v.d) as s, coalesce(nullif(r.excl_months, 0), 3) as m,
                    -- brokerage only: everything before the "## " line that opens the exclusivity part
                    case when r.excl_months = 0 then split_part(coalesce(p, ''), E'\n## ', 1) else coalesce(p, '') end as t
             from v)
  select replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(t,
    'לתקופה מיום {{order_date}}', 'לתקופה מיום ' || to_char(s, 'DD/MM/YYYY')),
    '{{deal_l}}', case when sale then 'למכירת' else 'להשכרת' end),
    '{{deal_n}}', case when sale then 'מכירה' else 'השכרה' end),
    '{{deal_c}}', case when sale then 'מכירת' else 'השכרת' end),
    '{{buyers}}', case when sale then 'קונים' else 'שוכרים' end),
    '{{buyer}}', case when sale then 'הקונה' else 'השוכר' end),
    '{{fee_line}}', case when sale then 'במכירה: סך של ' || fee || '% מהמחיר הכולל של הנכס'
                         when r.fee_value = 1 then 'בהשכרה: סך של חודש שכירות אחד'
                         else 'בהשכרה: סך של ' || fee || ' חודשי שכירות' end),
    '{{agreement_no}}', r.agreement_no::text),
    '{{order_date}}', to_char(d, 'DD/MM/YYYY')),
    '{{excl_end}}', to_char((s + make_interval(months => m))::date, 'DD/MM/YYYY'))
  from w
$$;

-- creating: a wrapper around 015's function (its checks stay in one place), then the exclusivity choice is stored.
-- An app that does not send the choice yet (an older cached version) gets the old agreement: 3 months from signing.
do $$ begin   -- rename once (safe to run this file again)
  if to_regprocedure('public.signing_create_015(jsonb)') is null then
    alter function public.signing_create(jsonb) rename to signing_create_015; end if;
end $$;
revoke execute on function public.signing_create_015(jsonb) from public, anon, authenticated;
create or replace function public.signing_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_months int; v_start date; v_res jsonb; v_today date := (now() at time zone 'Asia/Jerusalem')::date;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if coalesce(nullif(p->>'kind', ''), 'client_order') = 'owner_order' and nullif(p->>'excl_months', '') is not null then
    if p->>'excl_months' !~ '^\d+$' or (p->>'excl_months')::int not in (0, 3, 6, 9) then
      raise exception 'תקופת בלעדיות: 3, 6 או 9 חודשים' using errcode = '22023'; end if;
    v_months := (p->>'excl_months')::int;
    if v_months > 0 then
      if coalesce(p->>'excl_start', '') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'יש לבחור תאריך התחלה לבלעדיות' using errcode = '22023'; end if;
      v_start := (p->>'excl_start')::date;
      if v_start < v_today then raise exception 'תאריך ההתחלה של הבלעדיות לא יכול להיות לפני היום' using errcode = '22023'; end if;
      if v_start > v_today + 365 then raise exception 'תאריך ההתחלה של הבלעדיות רחוק מדי' using errcode = '22023'; end if;
    end if;
  end if;
  v_res := signing_create_015(p);
  if v_months is not null then
    update signing_requests set excl_months = v_months, excl_start = v_start where id = (v_res->>'id')::uuid;
  end if;
  return v_res;
end $$;
revoke execute on function public.signing_create(jsonb) from public, anon;
grant execute on function public.signing_create(jsonb) to authenticated;
