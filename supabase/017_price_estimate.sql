-- 017: "הערכת שווי (מסחרי)" = built sqm × built_per_sqm + plot dunams × plot_per_dunam.
-- Additive only: one settings row (defaults 4,000 ₪ per built sqm, 3,800,000 ₪ per plot dunam) and the function that saves it.
-- Leah edits both numbers in הגדרות. Nothing is deleted; existing rows are untouched.

insert into public.app_settings (key, value)
values ('price_estimate', '{"built_per_sqm":4000,"plot_per_dunam":3800000}')
on conflict (key) do nothing;

create or replace function public.save_price_estimate(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_b numeric; v_p numeric; v jsonb;
begin
  if not is_member() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  if jsonb_typeof(p->'built_per_sqm') <> 'number' or jsonb_typeof(p->'plot_per_dunam') <> 'number' then
    raise exception 'יש להזין מספרים' using errcode = '22023';
  end if;
  v_b := (p->>'built_per_sqm')::numeric; v_p := (p->>'plot_per_dunam')::numeric;
  if v_b < 0 or v_p < 0 or v_b > 1000000 or v_p > 1000000000 then
    raise exception 'ערך לא סביר' using errcode = '22023';
  end if;
  v := jsonb_build_object('built_per_sqm', round(v_b), 'plot_per_dunam', round(v_p));
  insert into app_settings (key, value) values ('price_estimate', v)
  on conflict (key) do update set value = excluded.value;
  return v;
end $$;
revoke execute on function public.save_price_estimate(jsonb) from public, anon;
grant execute on function public.save_price_estimate(jsonb) to authenticated;
