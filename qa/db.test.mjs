// Runs supabase/schema.sql on an in-memory Postgres (PGlite) with Supabase-like auth stubs,
// then checks RLS, atomic saves, idempotent retry and phone normalization.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync as readRaw } from 'node:fs';
// the repo keeps LF; a Windows checkout turns it into CRLF, which would leak "\r" into the agreements' wording
const readFileSync = (url, enc) => readRaw(url, enc).replace(/\r\n/g, '\n');
import assert from 'node:assert/strict';

const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace('LEAH_EMAIL@example.com', 'Leah@Example.com');
const migration = readFileSync(new URL('../supabase/002_feedback.sql', import.meta.url), 'utf8').replace('LEAH_EMAIL@example.com', 'leah2@example.com');
const photosSql = readFileSync(new URL('../supabase/004_photos.sql', import.meta.url), 'utf8');
const round2Sql = readFileSync(new URL('../supabase/005_round2.sql', import.meta.url), 'utf8');
const removeSql = readFileSync(new URL('../supabase/006_field_remove.sql', import.meta.url), 'utf8');
const multiSql = readFileSync(new URL('../supabase/007_multi_need.sql', import.meta.url), 'utf8');
const purposeSql = readFileSync(new URL('../supabase/008_multi_purpose.sql', import.meta.url), 'utf8');
const signingSql = readFileSync(new URL('../supabase/009_signing.sql', import.meta.url), 'utf8');
const signing2Sql = readFileSync(new URL('../supabase/010_signing2.sql', import.meta.url), 'utf8');
const matchesSql = readFileSync(new URL('../supabase/011_matches.sql', import.meta.url), 'utf8');
const colorsSql = readFileSync(new URL('../supabase/012_match_colors.sql', import.meta.url), 'utf8');
const yieldSql = readFileSync(new URL('../supabase/013_match_yield.sql', import.meta.url), 'utf8');
const ownerShareSql = readFileSync(new URL('../supabase/014_owner_share.sql', import.meta.url), 'utf8');
const LEAH = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; grant usage on schema public to service_role; alter default privileges in schema public grant all on tables to service_role; alter default privileges in schema public grant all on sequences to service_role;
  create schema extensions;
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated;
  grant all on storage.objects to anon, authenticated;
  insert into auth.users values ('${LEAH}', 'leah@example.com');
  insert into auth.users values ('44444444-4444-4444-8444-444444444444', 'stale-test@example.com'); -- existed before the run
`);
await db.exec(schema);
await db.exec(schema); // idempotent re-run
await db.exec(migration);
await db.exec(migration); // idempotent re-run
await db.exec(photosSql);
await db.exec(photosSql); // idempotent re-run
await db.exec(round2Sql);
await db.exec(round2Sql); // idempotent re-run
await db.exec(removeSql); await db.exec(removeSql);
await db.exec(multiSql); await db.exec(multiSql);
await db.exec(purposeSql); await db.exec(purposeSql);
await db.exec(signingSql); await db.exec(signingSql); // idempotent re-run
await db.exec(signing2Sql); await db.exec(signing2Sql);
await db.exec(`insert into auth.users values ('${OTHER}', 'other@example.com');`); // added after: NOT a member

let pass = 0;
const ok = (name) => { pass++; console.log('  ✓', name); };

async function as(role, uid, fn) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid || ''}', false); set role ${role};`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
}
const q = (sql, p) => db.query(sql, p).then(r => r.rows);
const fails = async (fn, re) => {
  try { await fn(); } catch (e) { if (re) assert.match(e.message, re); return e; }
  assert.fail('expected failure');
};

// seed counts
const counts = await q(`select
  (select count(*)::int from lead_deals) l, (select count(*)::int from lead_deals where status <> 'active') la,
  (select count(*)::int from owner_deals) o, (select count(*)::int from owner_deals where status <> 'active') oa,
  (select count(*)::int from option_lists) opts, (select count(*)::int from crm_members) m`);
assert.deepEqual(counts[0], { l: 10, la: 2, o: 8, oa: 2, opts: 15, m: 1 }); ok('seed: 10 leads, 8 owners, 2+2 archived, 15 options; only Leah email is a member (stale user is not)');
const both = await q(`select count(*)::int n from contacts c where exists (select 1 from lead_deals where contact_id=c.id)
  and exists (select 1 from owner_deals where contact_id=c.id)`);
assert.equal(both[0].n, 1); ok('seed: one contact in both modules');
const two = await q(`select count(*)::int n from (select contact_id from lead_deals group by 1 having count(*) = 2) x`);
assert.equal(two[0].n, 1); ok('seed: one contact with two lead deals');
const y = await q(`select yield_pct::float y from owner_deals where id='d2000000-0000-4000-8000-000000000001'`);
assert.equal(y[0].y, 6.5); ok('yield_pct generated: 13,000×12 ÷ 2,400,000 = 6.5%');
const s = await q(`select size_sqm::int s from lead_deals where id='d1000000-0000-4000-8000-000000000004'`);
assert.equal(s[0].s, 2000); ok('size_sqm: 2 dunam → 2000');

// phone normalization
for (const [raw, out] of [['0501234567', '050-1234567'], ['+972501234567', '050-1234567'], ['00972 50-123-4567', '050-1234567'],
  ['972501234567', '050-1234567'], ['050 123 45 67', '050-1234567'], ['(054)1234567', '054-1234567']]) {
  assert.equal((await q('select normalize_phone($1) p', [raw]))[0].p, out);
}
ok('normalize_phone: plain, +972, 00972, 972, spaces, brackets');
for (const bad of ['0401234567', '05012345', '050123456789', 'abc', '']) {
  await fails(() => q('select normalize_phone($1)', [bad]), /10 ספרות/);
}
ok('normalize_phone rejects invalid numbers');

// RLS: anon
await as('anon', null, async () => {
  for (const t of ['contacts', 'lead_deals', 'owner_deals', 'option_lists', 'custom_fields', 'crm_members']) {
    await fails(() => q(`select * from ${t}`), /permission denied/);
  }
  await fails(() => q(`select save_lead_deal('{}'::jsonb)`), /permission denied/);
});
ok('anon: no access to any table or RPC');

// RLS: logged-in non-member
await as('authenticated', OTHER, async () => {
  for (const t of ['contacts', 'lead_deals', 'owner_deals', 'option_lists', 'custom_fields', 'crm_members']) {
    assert.equal((await q(`select * from ${t}`)).length, 0, t);
  }
  await fails(() => q(`insert into contacts (phone,name,entity_type) values ('050-9999999','x','private')`), /row-level security/);
  await fails(() => q(`select save_lead_deal($1::jsonb)`, [{}]), /אין הרשאה/);
  const upd = await q(`update lead_deals set status='active', closed_at=null where status <> 'active' returning id`);
  assert.equal(upd.length, 0);
});
ok('authenticated non-member: sees nothing, cannot insert, update or call RPCs');

// member
await as('authenticated', LEAH, async () => {
  assert.equal((await q('select * from lead_deals')).length, 10);
  const opt = async (k, v) => (await q('select id from option_lists where list_key=$1 and value=$2', [k, v]))[0].id;
  const need = await opt('lead_need', 'לשכור'), purpose = await opt('lead_purpose', 'מחסן');
  const ownerPurpose = await opt('owner_purpose', 'מחסן');
  const base = {
    contact: { phone: '+972 52-777-0001', name: 'בדיקה', entity_type: 'private' },
    need_id: need, purpose_id: purpose, size_value: 2, size_unit: 'dunam', lat: 31.6, lng: 34.77, radius_m: 3000,
    height_m: 8, budget_value: 40, budget_kind: 'per_sqm', needed_by: '2027-01-01', custom: {},
  };
  const id = '33333333-3333-4333-8333-333333333333';
  const r = (await q('select save_lead_deal($1::jsonb) r', [{ ...base, id }]))[0].r;
  const c = (await q('select * from contacts where id=$1', [r.contact_id]))[0];
  assert.equal(c.phone, '052-7770001');
  ok('save_lead_deal creates contact (phone normalized) + deal');

  await q('select save_lead_deal($1::jsonb)', [{ ...base, id, height_m: 9 }]);
  assert.equal((await q('select count(*)::int n from lead_deals where id=$1', [id]))[0].n, 1);
  assert.equal(Number((await q('select height_m from lead_deals where id=$1', [id]))[0].height_m), 9);
  ok('retry with the same id updates, no duplicate');

  const before = (await q('select count(*)::int n from contacts'))[0].n;
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ ...base, id: null,
    contact: { phone: '0527770099', name: 'יתום', entity_type: 'private' }, need_id: purpose }]), /ערך לא תקין/);
  assert.equal((await q('select count(*)::int n from contacts'))[0].n, before);
  ok('invalid deal → contact not saved (atomic)');

  await q('select save_lead_deal($1::jsonb)', [{ ...base, id: null,
    contact: { phone: '0527770001', name: 'בדיקה מעודכן', entity_type: 'company', company_name: 'חברה' } }]);
  const c2 = (await q("select * from contacts where phone='052-7770001'"));
  assert.equal(c2.length, 1); assert.equal(c2[0].name, 'בדיקה מעודכן'); assert.equal(c2[0].company_name, 'חברה');
  ok('existing phone → same contact, name/company updated');

  await fails(() => q('select save_lead_deal($1::jsonb)', [{ ...base, id: null,
    contact: { phone: '0527770002', name: 'x', entity_type: 'company', company_name: '' } }]), /check constraint/);
  ok('company requires company name');

  const own = { contact: { phone: '0527770003', name: 'בעלים', entity_type: 'private' }, purpose_id: ownerPurpose,
    built_sqm: 500, plot_sqm: 800, lat: 31.6, lng: 34.77, address: 'כתובת', description: 'תיאור',
    deal_kind: 'rent', asking_price: 3000000, is_rented: true, monthly_rent: 16000, ai_price_per_sqm: 5000 };
  const ro = (await q('select save_owner_deal($1::jsonb) r', [own]))[0].r;
  const od = (await q('select yield_pct::float y, ai_price_per_sqm a from owner_deals where id=$1', [ro.id]))[0];
  assert.equal(od.y, 6.4); assert.equal(od.a, null);
  ok('owner rent + rented → yield 6.4%, no estimate stored for rent');
  const rs = (await q('select save_owner_deal($1::jsonb) r', [{ ...own, deal_kind: 'sale', is_rented: false, monthly_rent: 1 }]))[0].r;
  const sd = (await q('select is_rented, monthly_rent, yield_pct, ai_price_per_sqm::int a from owner_deals where id=$1', [rs.id]))[0];
  assert.deepEqual(sd, { is_rented: false, monthly_rent: null, yield_pct: null, a: 5000 });
  ok('owner sale, not rented → no rent, estimate stored');
  const rs2 = (await q('select save_owner_deal($1::jsonb) r', [{ ...own, contact: { ...own.contact, phone: '0527770004' }, deal_kind: 'sale', is_rented: true, monthly_rent: 16000 }]))[0].r;
  const sd2 = (await q('select is_rented, monthly_rent::int m, yield_pct::float y from owner_deals where id=$1', [rs2.id]))[0];
  assert.deepEqual(sd2, { is_rented: true, m: 16000, y: 6.4 });
  ok('005: sale + rented → monthly rent kept and yield computed');

  const o1 = (await q(`select (add_option('lead_need','לחכור')).*`))[0];
  const o2 = (await q(`select (add_option('lead_need','לחכור')).*`))[0];
  assert.equal(o1.id, o2.id);
  ok('add_option adds once, returns existing on repeat');

  await fails(() => q(`update lead_deals set status='closed' where id=$1`, [id]), /check constraint/);
  await q(`update lead_deals set status='closed', closed_at=now() where id=$1`, [id]);
  await q(`update lead_deals set status='active', closed_at=null where id=$1`, [id]);
  ok('archive/restore keeps status and closed_at consistent');

  const del = await q('delete from lead_deals where id=$1 returning id', [id]);
  assert.equal(del.length, 0);
  ok('no hard delete (0 rows)');

  // migration 002
  const r2 = (await q('select save_lead_deal($1::jsonb) r', [{ ...base, id: null, budget_currency: 'USD', address: ' אזור התעשייה, חולון ' }]))[0].r;
  const l2 = (await q('select budget_currency, address from lead_deals where id=$1', [r2.id]))[0];
  assert.deepEqual(l2, { budget_currency: 'USD', address: 'אזור התעשייה, חולון' });
  const l3 = (await q('select budget_currency from lead_deals where id=$1', [id]))[0];
  assert.equal(l3.budget_currency, 'ILS');
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ ...base, id: null, budget_currency: 'EUR' }]), /check constraint/);
  ok('002: lead address + currency (default ₪, $ allowed, other rejected)');
  const ro2 = (await q('select save_owner_deal($1::jsonb) r', [{ ...own, description: '  ' }]))[0].r;
  assert.equal((await q('select description from owner_deals where id=$1', [ro2.id]))[0].description, null);
  ok('002: owner description optional');
  const oid = (await q(`select (add_option('lead_need','לחכור')).id`))[0].id;
  await q('update option_lists set hidden = true where id=$1', [oid]);
  assert.equal((await q(`select (add_option('lead_need','לחכור')).hidden`))[0].hidden, false);
  await q('update option_lists set value = $2 where id=$1', [oid, 'לחכור לטווח ארוך']);
  await fails(() => q('update option_lists set value = $2 where id=$1', [oid, 'לשכור']), /duplicate key/);
  ok('002: rename option, hide/unhide, duplicate rename rejected');
  await fails(() => q(`insert into custom_fields (module,label,type,section) values ('lead','x','text','nowhere')`), /check constraint/);
  ok('002: custom field section validated');

  const cf = (await q(`insert into custom_fields (module,label,type) values ('lead','קומה','number') returning key`))[0];
  assert.match(cf.key, /^f_[0-9a-f]{10}$/);
  ok('custom field gets a generated key');

  // 004 photos
  const did = id, ph = (n) => ({ path: `${did}/0000000${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`, thumb: `${did}/0000000${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa_t.jpg`, w: 1600, h: 1200 });
  const r1 = (await q('select set_deal_photos($1,$2,$3::jsonb) r', ['lead', did, JSON.stringify([ph(1), ph(2)])]))[0].r;
  assert.deepEqual(r1.previous, []);
  assert.equal((await q('select jsonb_array_length(photos) n from lead_deals where id=$1', [did]))[0].n, 2);
  await q('select save_lead_deal($1::jsonb)', [{ ...base, id: did, height_m: 10 }]);
  assert.equal((await q('select jsonb_array_length(photos) n from lead_deals where id=$1', [did]))[0].n, 2);
  ok('004: photos saved by their own RPC; a normal deal save (old app) keeps them');
  await fails(() => q('select set_deal_photos($1,$2,$3::jsonb)', ['lead', did, JSON.stringify([1,2,3,4,5,6].map(ph))]), /עד 5/);
  await fails(() => q('select set_deal_photos($1,$2,$3::jsonb)', ['lead', did, JSON.stringify([{ path: 'other/x.jpg', thumb: 'other/x_t.jpg' }])]), /נתיב/);
  await fails(() => q('select set_deal_photos($1,$2,$3::jsonb)', ['lead', did, JSON.stringify([{ path: `${did}/../x.jpg`, thumb: `${did}/x_t.jpg` }])]), /נתיב/);
  await fails(() => q('select set_deal_photos($1,$2,$3::jsonb)', ['owner', did, '[]']), /לא נמצאה/);
  ok('004: max 5 photos, paths must sit under this deal id, wrong module rejected');
  await q(`insert into storage.objects (bucket_id, name) values ('deal-photos', $1)`, [ph(1).path]);
  assert.equal((await q(`select count(*)::int n from storage.objects where bucket_id='deal-photos'`))[0].n, 1);
  ok('004: member can upload and see photos in the private bucket');
  await q('select set_deal_photos($1,$2,$3::jsonb)', ['lead', did, JSON.stringify([{ ...ph(1), local: '"><img src=x onerror=alert(1)>', w: '1600' }])]);
  assert.deepEqual((await q('select photos from lead_deals where id=$1', [did]))[0].photos, [{ kind: 'image', path: ph(1).path, thumb: ph(1).thumb, w: 1600, h: 1200 }]);
  ok('004: only path/thumb/w/h are stored (extra fields like an HTML payload are dropped)');
  assert.equal((await q('delete from storage.objects where name=$1 returning id', [ph(1).path])).length, 0);
  await q('select set_deal_photos($1,$2,$3::jsonb)', ['lead', did, '[]']);
  assert.equal((await q('delete from storage.objects where name=$1 returning id', [ph(1).path])).length, 1);
  ok('004: a file still used by a deal cannot be deleted; once unused it can');
});

await as('authenticated', OTHER, async () => {
  assert.equal((await q(`select * from storage.objects`)).length, 0);
  await fails(() => q(`insert into storage.objects (bucket_id, name) values ('deal-photos', 'x/y.jpg')`), /row-level security/);
  await fails(() => q(`select set_deal_photos('lead', '33333333-3333-4333-8333-333333333333', '[]'::jsonb)`), /אין הרשאה/);
  assert.equal((await q(`delete from storage.objects returning id`)).length, 0);
});
await as('anon', null, async () => {
  assert.equal((await q(`select * from storage.objects`)).length, 0);
  await fails(() => q(`insert into storage.objects (bucket_id, name) values ('deal-photos', 'x/y.jpg')`), /row-level security/);
  await fails(() => q(`select set_deal_photos('lead', '33333333-3333-4333-8333-333333333333', '[]'::jsonb)`), /permission denied/);
});
ok('004: anon and logged-in non-members cannot see, upload, delete photos or call set_deal_photos');

// ───────── 005 round 2 ─────────
await as('authenticated', LEAH, async () => {
  const r = (await q('select save_lead_deal($1::jsonb) r', [{ contact: { phone: '0529990001', name: 'רק שם וטלפון', entity_type: 'private' } }]))[0].r;
  const l = (await q('select need_id, size_min, lat, needed_by, size_unit from lead_deals where id=$1', [r.id]))[0];
  assert.deepEqual(l, { need_id: null, size_min: null, lat: null, needed_by: null, size_unit: 'sqm' });
  const o = (await q('select save_owner_deal($1::jsonb) r', [{ contact: { phone: '0529990002', name: 'בעלים בלבד', entity_type: 'private' } }]))[0].r;
  const od = (await q('select purpose_id, deal_kind, asking_price, yield_pct from owner_deals where id=$1', [o.id]))[0];
  assert.deepEqual(od, { purpose_id: null, deal_kind: null, asking_price: null, yield_pct: null });
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ contact: { phone: '0529990003', name: '  ', entity_type: 'private' } }]), /check constraint/);
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ contact: { phone: '123', name: 'x', entity_type: 'private' } }]), /10 ספרות/);
  ok('005: a deal saves with phone + name only (lead and owner); phone and name still required');

  const b = (await q('select save_lead_deal($1::jsonb) r', [{ contact: { phone: '0529990004', name: 'דני מתווך', entity_type: 'broker', broker_license: ' 12345 ' } }]))[0].r;
  assert.deepEqual((await q('select entity_type, broker_license, company_name from contacts where id=$1', [b.contact_id]))[0], { entity_type: 'broker', broker_license: '12345', company_name: null });
  const cpy = (await q('select save_lead_deal($1::jsonb) r', [{ contact: { phone: '0529990005', name: 'רוני', entity_type: 'company', company_name: 'חברה בע"מ', company_number: '515555555' } }]))[0].r;
  await q('select save_lead_deal($1::jsonb)', [{ contact: { phone: '0529990005', name: 'רוני', entity_type: 'company', company_name: 'חברה בע"מ' } }]); // older client: no company_number key
  assert.equal((await q('select company_number from contacts where id=$1', [cpy.contact_id]))[0].company_number, '515555555');
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ contact: { phone: '0529990006', name: 'x', entity_type: 'company', company_name: '' } }]), /check constraint/);
  ok('005: broker with optional licence; company name required, ח.פ. optional and kept when an older app saves');

  const rid = '55555555-5555-4555-8555-555555555555';
  await q('select save_lead_deal($1::jsonb)', [{ id: rid, contact: { phone: '0529990007', name: 'טווח', entity_type: 'private' }, size_min: 500, size_max: 800, size_unit: 'sqm' }]);
  await q('select save_lead_deal($1::jsonb)', [{ id: rid, contact: { phone: '0529990007', name: 'טווח', entity_type: 'private' }, size_value: 500, size_unit: 'sqm' }]); // older client
  assert.deepEqual((await q('select size_min::int a, size_max::int b, size_value::int v from lead_deals where id=$1', [rid]))[0], { a: 500, b: 800, v: 500 });
  await q('select save_lead_deal($1::jsonb)', [{ id: rid, contact: { phone: '0529990007', name: 'טווח', entity_type: 'private' }, size_min: 2, size_max: null, size_unit: 'dunam' }]);
  assert.deepEqual((await q('select size_min_sqm::int a, size_max_sqm b from lead_deals where id=$1', [rid]))[0], { a: 2000, b: null });
  for (const bad of [{ size_min: -1 }, { size_min: 0 }, { size_min: 900, size_max: 800 }]) {
    await fails(() => q('select save_lead_deal($1::jsonb)', [{ id: rid, contact: { phone: '0529990007', name: 'טווח', entity_type: 'private' }, ...bad }]), /check constraint/);
  }
  const old = (await q(`select size_min::int a, size_max::int b from lead_deals where id='d1000000-0000-4000-8000-000000000004'`))[0];
  assert.deepEqual(old, { a: 2, b: 2 });
  ok('005: size range (one side is enough, dunam → m²); an older app never collapses a range; no negative / zero / reversed; old rows backfilled');

  await q('select save_owner_deal($1::jsonb)', [{ id: o.id, contact: { phone: '0529990002', name: 'בעלים בלבד', entity_type: 'private' }, notes: 'הערה' }]);
  await q('select save_owner_deal($1::jsonb)', [{ id: o.id, contact: { phone: '0529990002', name: 'בעלים בלבד', entity_type: 'private' } }]); // older client
  assert.equal((await q('select notes from owner_deals where id=$1', [o.id]))[0].notes, 'הערה');
  ok('005: owner notes; kept when an older app saves');

  const vid = { kind: 'video', path: `${o.id}/0000000a-aaaa-4aaa-8aaa-aaaaaaaaaaaa.mp4`, thumb: `${o.id}/0000000a-aaaa-4aaa-8aaa-aaaaaaaaaaaa_t.jpg`, w: 1920, h: 1080 };
  const img = { path: `${o.id}/0000000b-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`, thumb: `${o.id}/0000000b-aaaa-4aaa-8aaa-aaaaaaaaaaaa_t.jpg`, w: 10, h: 10 };
  await q('select set_deal_photos($1,$2,$3::jsonb)', ['owner', o.id, JSON.stringify([vid, img])]);
  assert.deepEqual((await q('select photos from owner_deals where id=$1', [o.id]))[0].photos.map(x => x.kind), ['video', 'image']);
  await fails(() => q('select set_deal_photos($1,$2,$3::jsonb)', ['owner', o.id, JSON.stringify([{ ...img, kind: 'video' }])]), /נתיב/);
  ok('005: media items carry a kind; video paths accepted by the RPC (uploads stay image-only until the bucket allows video)');
});

// ───────── 005: older app versions never destroy round-2 data ─────────
await as('authenticated', LEAH, async () => {
  const C = (phone, extra = {}) => ({ phone, name: 'בדיקת גרסה', entity_type: 'private', ...extra });
  const oid1 = '66666666-6666-4666-8666-666666666661';
  await q('select save_lead_deal($1::jsonb)', [{ v: 2, id: oid1, contact: { v: 2, ...C('0528880001') }, size_min: 500, size_max: null, size_unit: 'sqm' }]);
  await q('select save_lead_deal($1::jsonb)', [{ id: oid1, contact: C('0528880001'), size_value: 500, size_unit: 'sqm' }]); // older app
  assert.deepEqual((await q('select size_min::int a, size_max b from lead_deals where id=$1', [oid1]))[0], { a: 500, b: null });
  ok('005: an older app keeps a one-sided range ("מ־500") as it is');

  const oid2 = '66666666-6666-4666-8666-666666666662';
  await q('select save_owner_deal($1::jsonb)', [{ v: 2, id: oid2, contact: { v: 2, ...C('0528880002') }, deal_kind: 'sale', asking_price: 3000000, is_rented: true, monthly_rent: 15000 }]);
  await q('select save_owner_deal($1::jsonb)', [{ id: oid2, contact: C('0528880002'), deal_kind: 'sale', asking_price: 3000000, is_rented: null, monthly_rent: null }]); // older app
  assert.deepEqual((await q('select is_rented, monthly_rent::int m, yield_pct::float y from owner_deals where id=$1', [oid2]))[0], { is_rented: true, m: 15000, y: 6 });
  await q('select save_owner_deal($1::jsonb)', [{ v: 2, id: oid2, contact: { v: 2, ...C('0528880002') }, deal_kind: 'sale', asking_price: 3000000, is_rented: false }]);
  assert.deepEqual((await q('select is_rented, monthly_rent from owner_deals where id=$1', [oid2]))[0], { is_rented: false, monthly_rent: null });
  ok('005: an older app keeps rent + yield of a sale; the new app can still change them');

  await q('select save_lead_deal($1::jsonb)', [{ v: 2, contact: { v: 2, ...C('0528880003', { entity_type: 'broker', broker_license: '777' }) } }]);
  await q('select save_lead_deal($1::jsonb)', [{ contact: C('0528880003', { entity_type: '' }) }]); // older app: no broker choice
  assert.deepEqual((await q(`select entity_type, broker_license from contacts where phone='052-8880003'`))[0], { entity_type: 'broker', broker_license: '777' });
  await q('select save_lead_deal($1::jsonb)', [{ v: 2, contact: { v: 2, ...C('0528880003') } }]); // new app: broker → private on purpose
  assert.deepEqual((await q(`select entity_type, broker_license from contacts where phone='052-8880003'`))[0], { entity_type: 'private', broker_license: null });
  ok('005: an older app keeps a broker a broker (and the licence); the new app can still change it');
});

// ───────── 005 on a database whose constraints have other names ─────────
{
  const db2 = new PGlite();
  await db2.exec(`
    create schema auth; create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon nologin; create role authenticated nologin;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);`);
  await db2.exec(schema); await db2.exec(migration); await db2.exec(photosSql);
  const cons = (await db2.query(`select conname, conrelid::regclass::text t from pg_constraint where contype='c' and conrelid in ('public.contacts'::regclass, 'public.owner_deals'::regclass)`)).rows;
  let k = 0;
  for (const c of cons) await db2.exec(`alter table ${c.t} rename constraint "${c.conname}" to "renamed_${k++}"`);
  await db2.exec(round2Sql);
  await db2.exec(`insert into public.contacts (phone, name, entity_type) values ('050-7770001', 'מתווך', 'broker')`);
  await assert.rejects(db2.exec(`insert into public.contacts (phone, name, entity_type) values ('050-7770002', 'x', 'company')`), /check constraint/);
  await db2.exec(`insert into public.owner_deals (contact_id, deal_kind, is_rented, monthly_rent) select id, 'sale', true, 9000 from public.contacts where phone='050-7770001'`);
  await assert.rejects(db2.exec(`insert into public.owner_deals (contact_id, is_rented, monthly_rent) select id, false, 9000 from public.contacts where phone='050-7770001'`), /check constraint/);
  ok('005 on a copy where every check constraint has another name: old rules replaced, new rules active');
}

await as('authenticated', LEAH, async () => {
  const f = (await q("insert into custom_fields (module,label,type) values ('owner','ח.פ','text') returning id"))[0];
  await q('update custom_fields set hidden = true where id=$1', [f.id]);
  assert.equal((await q('select hidden from custom_fields where id=$1', [f.id]))[0].hidden, true);
});
await as('authenticated', OTHER, async () => {
  assert.equal((await q("update custom_fields set hidden = false returning id")).length, 0);
});
ok('006: a member can remove (hide) an added field; a non-member cannot touch fields');
await as('authenticated', LEAH, async () => {
  const opt = async (v) => (await q("select id from option_lists where list_key='lead_need' and value=$1", [v]))[0].id;
  const [buy, inv, rent] = [await opt('לקנות'), await opt('להשקעה'), await opt('לשכור')];
  assert.equal((await q('select count(*)::int n from lead_deals where need_id is not null and need_ids <> array[need_id]'))[0].n, 0);
  const contact = { phone: '0528880001', name: 'כמה צרכים', entity_type: 'private' };
  const id = (await q('select save_lead_deal($1::jsonb) r', [{ contact, need_ids: [buy, inv, buy] }]))[0].r.id;
  let row = (await q('select need_id, need_ids from lead_deals where id=$1', [id]))[0];
  assert.deepEqual([row.need_id, row.need_ids], [buy, [buy, inv]]);
  await q('select save_lead_deal($1::jsonb)', [{ id, contact, need_id: buy }]);    // older app, same first need: others kept
  assert.deepEqual((await q('select need_ids from lead_deals where id=$1', [id]))[0].need_ids, [buy, inv]);
  await q('select save_lead_deal($1::jsonb)', [{ id, contact, need_id: rent }]);   // older app, need changed
  row = (await q('select need_id, need_ids from lead_deals where id=$1', [id]))[0];
  assert.deepEqual([row.need_id, row.need_ids], [rent, [rent]]);
  await q('select save_lead_deal($1::jsonb)', [{ id, contact, need_ids: [] }]);
  row = (await q('select need_id, need_ids from lead_deals where id=$1', [id]))[0];
  assert.deepEqual([row.need_id, row.need_ids], [null, []]);
  const purpose = (await q("select id from option_lists where list_key='lead_purpose' limit 1"))[0].id;
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ id, contact, need_ids: [purpose] }]), /./);
});
ok('007: several needs saved in order without repeats; older app keeps or replaces them safely; wrong list rejected');
await as('authenticated', LEAH, async () => {
  const opt = async (k, v) => (await q('select id from option_lists where list_key=$1 and value=$2', [k, v]))[0].id;
  const [store, shop, office, buy, inv] = [await opt('lead_purpose', 'מחסן'), await opt('lead_purpose', 'מסחר / חנות'), await opt('lead_purpose', 'משרדים'),
    await opt('lead_need', 'לקנות'), await opt('lead_need', 'להשקעה')];
  assert.equal((await q('select count(*)::int n from lead_deals where purpose_id is not null and purpose_ids <> array[purpose_id]'))[0].n, 0);
  const contact = { phone: '0528880002', name: 'כמה ייעודים', entity_type: 'private' };
  const id = (await q('select save_lead_deal($1::jsonb) r', [{ contact, need_ids: [buy, inv], purpose_ids: [shop, store, shop] }]))[0].r.id;
  let row = (await q('select need_ids, purpose_id, purpose_ids from lead_deals where id=$1', [id]))[0];
  assert.deepEqual([row.need_ids, row.purpose_id, row.purpose_ids], [[buy, inv], shop, [shop, store]]);
  await q('select save_lead_deal($1::jsonb)', [{ id, contact, need_id: buy, purpose_id: shop }]);    // older app, same first values
  row = (await q('select need_ids, purpose_ids from lead_deals where id=$1', [id]))[0];
  assert.deepEqual([row.need_ids, row.purpose_ids], [[buy, inv], [shop, store]]);
  await q('select save_lead_deal($1::jsonb)', [{ id, contact, need_id: buy, purpose_id: office }]);  // older app, purpose changed
  row = (await q('select need_ids, purpose_id, purpose_ids from lead_deals where id=$1', [id]))[0];
  assert.deepEqual([row.need_ids, row.purpose_id, row.purpose_ids], [[buy, inv], office, [office]]);
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ id, contact, purpose_ids: [buy] }]), /./);
});
ok('008: several purposes per lead, in order, no repeats; needs untouched; older app safe; wrong list rejected');

/* ── 009: brokerage-order signing ── */
const owner1 = 'd2000000-0000-4000-8000-000000000001';
const addr1 = (await q('select address from owner_deals where id=$1', [owner1]))[0].address;
const tpl = (await q("select version, broker_name, broker_license, office_name, length(body) n from agreement_templates where is_active and kind = $1", ['client_order']));
assert.equal(tpl.length, 1); assert.deepEqual([tpl[0].version, tpl[0].broker_name, tpl[0].broker_license, tpl[0].office_name], [1, 'ליאה ארז', '3156857', 'פריים לוקיישן']);
assert.ok(tpl[0].n > 1500);
ok('009: one active agreement text v1 (ליאה ארז, 3156857, פריים לוקיישן), idempotent re-run');
const parts = (await q('select address_parts($1) p', ['הגפן 5, קריית גת']))[0].p;
assert.ok(parts.includes('הגפן') && parts.includes('קריית גת') && !parts.some(x => /\d/.test(x)), String(parts));
ok('009: address_parts("הגפן 5, קריית גת") → street and city, no house number');

let req1, req2;
await as('authenticated', LEAH, async () => {
  const street = (await q('select address_parts($1) p', [addr1]))[0].p.find(x => !/\s/.test(x));
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: owner1, teaser_text: `נכס יפה ב${street}`, contact: { phone: '0541234000', name: 'א' } }]), /הכתובת/);
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: owner1, contact: { phone: '123', name: 'א' } }]), /נייד/);
  const before = (await q('select count(*)::int n from contacts'))[0].n;
  req1 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: owner1, teaser_text: 'חזית רחבה', contact: { phone: '054-1239999', name: 'לקוח חדש' } }]))[0].r;
  assert.equal(req1.agreement_no, 76773); assert.ok(req1.token.length >= 40 && /^[A-Za-z0-9_-]+$/.test(req1.token));
  assert.equal((await q('select count(*)::int n from contacts'))[0].n, before + 1);
  const known = (await q('select phone, name from contacts where id <> $1 limit 1', [req1.contact_id]))[0];
  req2 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: owner1, contact: { phone: known.phone, name: 'שם אחר' } }]))[0].r;
  assert.equal(req2.agreement_no, 76774);
  assert.equal((await q('select name from contacts where id=$1', [req2.contact_id]))[0].name, known.name);
  const n = await q(`select type, title from notifications order by created_at`);
  assert.equal(n.filter(x => x.type === 'signing_sent').length, 2);
  const row = (await q('select teaser_snapshot t, address_snapshot a, status from signing_requests where id=$1', [req1.id]))[0];
  assert.equal(row.a, addr1); assert.equal(row.status, 'sent'); assert.equal(row.t.teaser_text, 'חזית רחבה');
});
ok('009: signing_create — numbers 76773, 76774; url-safe token; teaser with a street rejected; bad phone rejected; new phone → new contact, known phone keeps its name; "נשלחה" notification');

await as('authenticated', OTHER, () => fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: owner1, contact: { phone: '0541234001', name: 'x' } }]), /הרשאה/));
await as('authenticated', OTHER, async () => assert.equal((await q('select count(*)::int n from signing_requests'))[0].n, 0));
for (const t of ['signing_requests', 'notifications', 'agreement_templates', 'app_settings'])
  await as('anon', null, () => fails(() => q(`select * from ${t}`), /denied/));
for (const f of ['signing_public_get($1)', 'signing_public_begin($1)'])
  for (const role of ['anon', 'authenticated']) await as(role, role === 'anon' ? null : LEAH, () => fails(() => q(`select ${f}`, [req1.token]), /denied/));
await as('anon', null, () => fails(() => q('select signing_create($1::jsonb)', [{}]), /denied/));
ok('009: non-member sees nothing and cannot create; anon cannot read any signing table; public functions closed to anon AND to Leah\'s login');

const addrParts = (await q('select address_parts($1) p', [addr1]))[0].p;
await as('service_role', null, async () => {
  const g = (await q('select signing_public_get($1) r', [req1.token]))[0].r;
  assert.equal(g.state, 'open'); assert.equal(g.agreement_no, 76773);
  const flat = JSON.stringify(g);
  for (const part of addrParts) assert.ok(!flat.includes(part), 'pre-sign payload leaks address part ' + part);
  assert.ok(!('address' in g && g.address)); assert.ok(!/lat|lng/.test(Object.keys(g.teaser).join()));
  assert.equal((await q('select status from signing_requests where id=$1', [req1.id]))[0].status, 'opened');
  assert.equal((await q('select signing_public_get($1) r', ['nope']))[0].r.state, 'not_found');
});
ok('009: public get before signing → teaser + text, NO address part anywhere in the payload; marks "נפתחה"');

await as('service_role', null, async () => {
  const b = (await q('select signing_public_begin($1) r', [req1.token]))[0].r;
  assert.equal(b.state, 'ok'); assert.ok(!('token' in b.request)); assert.equal(b.template.version, 1);
  const done = { id: req1.id, signed_at: new Date().toISOString(), full_name: 'ישראל ישראלי', id_number: '000000018', home_address: 'הרצל 1, חיפה',
    signature_png_path: 'x/sig.png', pdf_path: 'x/a.pdf', pdf_sha256: 'ab'.repeat(32), ip: '203.0.113.7', user_agent: 'UA' };
  const c = (await q('select signing_public_complete($1::jsonb) r', [done]))[0].r;
  assert.equal(c.state, 'signed'); assert.equal(c.address, addr1);
  assert.equal((await q('select signing_public_complete($1::jsonb) r', [{ ...done, full_name: 'אחר' }]))[0].r.state, 'already');
  const g = (await q('select signing_public_get($1) r', [req1.token]))[0].r;
  assert.equal(g.state, 'signed'); assert.equal(g.address, addr1); assert.equal(g.pdf_path, 'x/a.pdf');
  assert.equal((await q('select signing_public_begin($1) r', [req1.token]))[0].r.state, 'signed');
  const n = (await q(`select title, body from notifications where type='signing_signed'`));
  assert.equal(n.length, 1); assert.equal(n[0].title, 'ישראל ישראלי חתם/ה על הזמנת התיווך'); assert.match(n[0].body, /76773/);
});
ok('009: begin → complete signs once (second submit "already"); after signing the address + PDF path come back; "חתם/ה" notification');

await as('service_role', null, async () => {
  for (let i = 0; i < 10; i++) assert.equal((await q('select signing_public_begin($1) r', [req2.token]))[0].r.state, 'ok');
  assert.equal((await q('select signing_public_begin($1) r', [req2.token]))[0].r.state, 'rate_limited');
});
await as('authenticated', LEAH, async () => {
  await q('select signing_cancel($1)', [req2.id]);
  await q('select signing_cancel($1)', [req1.id]); // signed stays signed
  assert.deepEqual((await q('select agreement_no, status from signing_requests order by agreement_no')).map(r => r.status), ['signed', 'cancelled']);
  await q('select notifications_mark_read()');
  assert.equal((await q('select count(*)::int n from notifications where read_at is null'))[0].n, 0);
});
await as('service_role', null, async () => {
  assert.equal((await q('select signing_public_get($1) r', [req2.token]))[0].r.state, 'cancelled');
  assert.equal((await q('select signing_public_begin($1) r', [req2.token]))[0].r.state, 'cancelled');
});
let req3;
await as('authenticated', LEAH, async () => { req3 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: owner1, contact: { phone: '0541239999' } }]))[0].r; });
await q(`update signing_requests set expires_at = now() - interval '1 minute' where id=$1`, [req3.id]);
await as('service_role', null, async () => {
  assert.equal((await q('select signing_public_complete($1::jsonb) r', [{ id: req3.id, full_name: 'x' }]))[0].r.state, 'already');
  assert.equal((await q('select signing_public_get($1) r', [req3.token]))[0].r.state, 'expired');
});
ok('009: 10 attempts per hour then "rate_limited"; cancel stops the link (a signed one stays signed); expired link refused; mark-read clears the bell');

await fails(() => q(`update agreement_templates set body = body || ' x' where version = 1`), /אינו ניתן לשינוי/);
await q(`update agreement_templates set is_active = is_active where version = 1`);
ok('009: a saved agreement text cannot be edited (only switched on/off; new wording = new version)');

await q(`update signing_requests set signed_at = now() - interval '31 days', expires_at = now() - interval '1 day' where id=$1`, [req1.id]);
await as('service_role', null, async () => assert.equal((await q('select signing_public_get($1) r', [req1.token]))[0].r.state, 'expired'));
await q(`update signing_requests set signed_at = now() - interval '29 days' where id=$1`, [req1.id]);
await as('service_role', null, async () => assert.equal((await q('select signing_public_get($1) r', [req1.token]))[0].r.state, 'signed'));
ok('009: a signed link shows the address + copy for 30 days after signing, then closes');

await as('authenticated', LEAH, async () => {
  const street = addrParts.find(x => !/\s/.test(x));
  const optId = (await q(`insert into option_lists (list_key, value, sort) values ('owner_purpose', $1, 999) returning id`, ['חנות ב' + street]))[0].id;
  await q('update owner_deals set purpose_id = $1 where id = $2', [optId, owner1]);
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: owner1, contact: { phone: '0541239999' } }]), /הכתובת/);
});
ok('009: the address check also covers the purpose shown to the client');

/* ── 010: drafts, existing leads, broker cooperation, notification info ── */
const owner2 = 'd2000000-0000-4000-8000-000000000002';
let s1, s2, s3;
await as('authenticated', LEAH, async () => {
  const before = (await q('select count(*)::int n from lead_deals'))[0].n;
  s1 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: owner2, contact: { phone: '0547001001', name: 'לקוח טיוטה' } }]))[0].r;
  assert.equal(s1.draft_created, true);
  const lead = (await q('select is_draft, need_ids, purpose_ids, notes, contact_id from lead_deals where id=$1', [s1.lead_id]))[0];
  assert.equal(lead.is_draft, true); assert.equal(lead.contact_id, s1.contact_id); assert.match(lead.notes, /נוצר מהחתמה/);
  assert.equal((await q('select count(*)::int n from lead_deals'))[0].n, before + 1);
  assert.equal((await q('select lead_deal_id from signing_requests where id=$1', [s1.id]))[0].lead_deal_id, s1.lead_id);
  // same phone again → the existing lead, no second draft
  const again = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: owner2, contact: { phone: '054-700-1001', name: 'x' } }]))[0].r;
  assert.equal(again.draft_created, false); assert.equal(again.lead_id, s1.lead_id);
  // picked from the leads list
  const anyLead = (await q(`select id, contact_id from lead_deals where not is_draft limit 1`))[0];
  s2 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: owner2, lead_id: anyLead.id }]))[0].r;
  assert.equal(s2.contact_id, anyLead.contact_id); assert.equal(s2.draft_created, false);
  // completing the draft from the form clears the mark
  await q('select save_lead_deal($1::jsonb)', [{ id: s1.lead_id, contact: { phone: '0547001001', name: 'לקוח טיוטה', entity_type: 'private' }, notes: 'הושלם' }]);
  assert.equal((await q('select is_draft from lead_deals where id=$1', [s1.lead_id]))[0].is_draft, false);
});
ok('010: new client (name + phone) → draft lead linked to the request; same phone reuses it; a lead can be picked; saving the form completes the draft');

await as('authenticated', LEAH, async () => {
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: owner2, kind: 'broker_coop', contact: { phone: '0547002002', name: 'מתווך' } }]), /סוג שת/);
  const leadsBefore = (await q('select count(*)::int n from lead_deals'))[0].n;
  s3 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: owner2, kind: 'broker_coop', coop_type: 'referral', coop_notes: '25% למתווך המוכר',
    contact: { phone: '0547002002', name: 'דני מתווך' } }]))[0].r;
  assert.equal((await q('select count(*)::int n from lead_deals'))[0].n, leadsBefore, 'a broker is not a lead');
  assert.equal((await q('select entity_type from contacts where id=$1', [s3.contact_id]))[0].entity_type, 'broker');
  assert.equal(s3.lead_id, null);
});
await as('service_role', null, async () => {
  const g = (await q('select signing_public_get($1) r', [s3.token]))[0].r;
  assert.equal(g.kind, 'broker_coop'); assert.equal(g.title, 'הסכם שת"פ בין מתווכים');
  assert.match(g.body, /\(להלן: "העמלה"\):\nהפניה\nהערות \(אחוזים\): 25% למתווך המוכר\n4\. /);
  assert.ok(!g.body.includes('{{split}}'));
  const b = (await q('select signing_public_begin($1) r', [s3.token]))[0].r;
  assert.equal(b.body, g.body); assert.equal(b.request.kind, 'broker_coop');
  await q('select signing_public_complete($1::jsonb)', [{ id: s3.id, signed_at: new Date().toISOString(), full_name: 'דני מתווך', id_number: '000000018',
    home_address: 'x 1', license: '1234567', signature_png_path: 'a', pdf_path: 'b', pdf_sha256: 'c', ip: '1', user_agent: 'u' }]);
  const n = (await q(`select title from notifications where signing_request_id=$1 and type='signing_signed'`, [s3.id]))[0];
  assert.equal(n.title, 'דני מתווך חתם/ה על הסכם שת״פ');
  const info = (await q('select signing_public_notify_info($1) r', [s3.id]))[0].r;
  assert.deepEqual([info.email, info.whatsapp, info.kind_label, info.request.signer_license], ['liaherez@gmail.com', '972505544524', 'הסכם שת״פ', '1234567']);
  assert.ok(!('token' in info.request));
  await q('select signing_public_notified($1, $2, null)', [s3.id, 'email']);
  await q('select signing_public_notified($1, $2, $3)', [s3.id, 'whatsapp', 'timeout']);
  const row = (await q('select notified_email_at, notified_whatsapp_at, notify_error from signing_requests where id=$1', [s3.id]))[0];
  assert.ok(row.notified_email_at && !row.notified_whatsapp_at); assert.equal(row.notify_error, 'whatsapp: timeout');
});
assert.equal((await q('select broker_license from contacts where id=$1', [s3.contact_id]))[0].broker_license, '1234567');
for (const f of ['signing_public_notify_info($1)', 'signing_public_notified($1, null, null)'])
  for (const role of ['anon', 'authenticated']) await as(role, role === 'anon' ? null : LEAH, () => fails(() => q(`select ${f}`, [s3.id]), /denied/));
ok('010: broker co-op — type required; broker saved as a broker contact (not a lead); section 3 shows the type + notes; licence kept; "חתם/ה על הסכם שת״פ"; notify info + log; closed to anon and Leah');

// ---- 011: categories, lead source, matches settings + dismissals (applied on top of the data above, twice)
const before = (await q('select (select count(*)::int from lead_deals) l, (select count(*)::int from owner_deals) o, (select count(*)::int from contacts) c'))[0];
await db.exec(matchesSql); await db.exec(matchesSql);
const after = (await q('select (select count(*)::int from lead_deals) l, (select count(*)::int from owner_deals) o, (select count(*)::int from contacts) c'))[0];
assert.deepEqual(after, before);
assert.equal((await q(`select count(*)::int n from option_lists where list_key='category'`))[0].n, 13);
assert.equal((await q(`select count(*)::int n from option_lists where list_key='lead_source'`))[0].n, 7);
assert.equal((await q(`select count(*)::int n from lead_deals where category_ids <> '{}'`))[0].n, 0);
ok('011: runs twice on existing data; nothing deleted; 13 categories + 7 sources; existing deals have no category');

await as('authenticated', LEAH, async () => {
  const opt = async (k, v) => (await q('select id from option_lists where list_key=$1 and value=$2', [k, v]))[0].id;
  const car = await opt('category', 'רכב'), fashion = await opt('category', 'אופנה'), google = await opt('lead_source', 'גוגל');
  const need = await opt('lead_need', 'לשכור'), purpose = await opt('lead_purpose', 'מחסן'), oPurpose = await opt('owner_purpose', 'מחסן');
  const lid = '55555555-5555-4555-8555-555555555551', oid = '55555555-5555-4555-8555-555555555552';
  const lead = { id: lid, contact: { phone: '0547555001', name: 'מתעניין קטגוריה', entity_type: 'private', lead_source_id: google },
    need_ids: [need], purpose_ids: [purpose], category_ids: [car, fashion, car], size_min: 300, size_max: 500, size_unit: 'sqm' };
  const r = (await q('select save_lead_deal($1::jsonb) r', [lead]))[0].r;
  const row = (await q('select category_ids, is_draft from lead_deals where id=$1', [lid]))[0];
  assert.deepEqual(row.category_ids, [car, fashion]);
  assert.equal((await q('select lead_source_id from contacts where id=$1', [r.contact_id]))[0].lead_source_id, google);
  // an older app (no category_ids, no lead_source_id) keeps both
  await q('select save_lead_deal($1::jsonb)', [{ id: lid, contact: { phone: '0547555001', name: 'מתעניין קטגוריה', entity_type: 'private' }, need_ids: [need], purpose_ids: [purpose] }]);
  assert.deepEqual((await q('select category_ids from lead_deals where id=$1', [lid]))[0].category_ids, [car, fashion]);
  assert.equal((await q('select lead_source_id from contacts where id=$1', [r.contact_id]))[0].lead_source_id, google);
  // explicit clear
  await q('select save_lead_deal($1::jsonb)', [{ ...lead, category_ids: null, contact: { ...lead.contact, lead_source_id: null } }]);
  assert.deepEqual((await q('select category_ids from lead_deals where id=$1', [lid]))[0].category_ids, []);
  assert.equal((await q('select lead_source_id from contacts where id=$1', [r.contact_id]))[0].lead_source_id, null);
  // wrong list rejected
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ ...lead, category_ids: [need] }]));
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ ...lead, contact: { ...lead.contact, lead_source_id: car } }]));
  // owner
  await q('select save_owner_deal($1::jsonb)', [{ id: oid, v: 1, contact: { phone: '0547555002', name: 'בעלים קטגוריה', entity_type: 'private' },
    purpose_id: oPurpose, built_sqm: 400, deal_kind: 'rent', asking_price: 20000, category_ids: [fashion] }]);
  assert.deepEqual((await q('select category_ids from owner_deals where id=$1', [oid]))[0].category_ids, [fashion]);
  // one shared list: a value added once is there for both
  const added = (await q(`select (add_option('category', 'מזון')).list_key k`))[0].k;
  assert.equal(added, 'category');
});
ok('011: categories (multi, deduped) + lead source saved; an older app keeps them; [] / null clears; other lists rejected; one shared list');

await as('authenticated', LEAH, async () => {
  const cur = (await q(`select value from app_settings where key='match_settings'`))[0].value;
  assert.deepEqual(cur.weights, { category: 25, area: 25, purpose: 20, size: 15, budget: 15, height: 0 });
  assert.equal(cur.must.deal_type, true);
  const good = { version: 1, weights: { category: 30, area: 20, purpose: 20, size: 15, budget: 15, height: 0 }, must: { deal_type: true, category: true, area: false, purpose: false } };
  await q('select save_match_settings($1::jsonb)', [good]);
  assert.equal((await q(`select value from app_settings where key='match_settings'`))[0].value.weights.category, 30);
  await fails(() => q('select save_match_settings($1::jsonb)', [{ ...good, weights: { ...good.weights, category: 35 } }]), /100/);
  await fails(() => q('select save_match_settings($1::jsonb)', [{ ...good, weights: { ...good.weights, category: 12.5, area: 37.5 } }]));
  await fails(() => q('select save_match_settings($1::jsonb)', [{ ...good, weights: { ...good.weights, extra: 0 } }]));
  await fails(() => q('select save_match_settings($1::jsonb)', [{ ...good, version: 2 }]));
  await fails(() => q(`update app_settings set value='{}' where key='match_settings' returning key`).then(r => { if (!r.length) throw new Error('blocked'); }));
  const l = '55555555-5555-4555-8555-555555555551', o = '55555555-5555-4555-8555-555555555552';
  await q('select dismiss_match($1, $2, $3)', [l, o, 'מחיר']); await q('select dismiss_match($1, $2, $3)', [l, o, 'אזור']);
  const d = await q('select reason from match_dismissals');
  assert.deepEqual(d.map(x => x.reason), ['אזור']);
  await q('select restore_match($1, $2)', [l, o]);
  assert.equal((await q('select count(*)::int n from match_dismissals'))[0].n, 0);
  await q('select dismiss_match($1, $2, null)', [l, o]);
});
for (const role of ['anon', 'authenticated']) {
  const uid = role === 'anon' ? null : OTHER;
  await as(role, uid, async () => {
    await fails(() => q('select save_match_settings($1::jsonb)', [{ version: 1, weights: { category: 100, area: 0, purpose: 0, size: 0, budget: 0, height: 0 }, must: { deal_type: true, category: false, area: false, purpose: false } }]));
    await fails(() => q('select dismiss_match($1, $2, null)', ['55555555-5555-4555-8555-555555555551', '55555555-5555-4555-8555-555555555552']));
    const seen = await q('select * from match_dismissals').catch(() => []);
    assert.equal(seen.length, 0);
  });
}
ok('011: weights must sum to 100 (whole numbers, known keys, version 1); only through the function; dismiss / restore; anon and non-members get nothing');

// ---- 012: score colours
await db.exec(colorsSql); await db.exec(colorsSql);
let ms = (await q(`select value from app_settings where key='match_settings'`))[0].value;
assert.deepEqual(ms.colors, { green: 75, yellow: 50 }); assert.equal(ms.weights.category, 30, 'saved weights kept');
assert.equal((await q('select count(*)::int n from match_dismissals'))[0].n, 1, 'nothing deleted');
await as('authenticated', LEAH, async () => {
  const base = { version: 1, weights: ms.weights, must: ms.must };
  await q('select save_match_settings($1::jsonb)', [{ ...base, colors: { green: 85, yellow: 60 } }]);
  assert.deepEqual((await q(`select value from app_settings where key='match_settings'`))[0].value.colors, { green: 85, yellow: 60 });
  await q('select save_match_settings($1::jsonb)', [base]);   // older app: no colours → kept
  assert.deepEqual((await q(`select value from app_settings where key='match_settings'`))[0].value.colors, { green: 85, yellow: 60 });
  const w5 = { ...base.weights }; delete w5.height;
  await fails(() => q('select save_match_settings($1::jsonb)', [{ ...base, weights: { ...w5, extra: 0 } }]));   // 6 keys, one misspelled
  const m3 = { ...base.must }; delete m3.purpose;
  await fails(() => q('select save_match_settings($1::jsonb)', [{ ...base, must: { ...m3, other: true } }]));
  for (const colors of [{ green: 75, red: 50 }, { green: 50, yellow: 60 }, { green: 60, yellow: 60 }, { green: 101, yellow: 50 }, { green: 75.5, yellow: 50 }, { green: 75 }, { green: 75, yellow: 50, red: 10 }, 'x'])
    await fails(() => q('select save_match_settings($1::jsonb)', [{ ...base, colors }]));
  await fails(() => q('select save_match_settings($1::jsonb)', [{ ...base, weights: { ...base.weights, category: 35 }, colors: { green: 75, yellow: 50 } }]), /100/);
});
await as('authenticated', OTHER, async () => {
  await fails(() => q('select save_match_settings($1::jsonb)', [{ version: 1, weights: ms.weights, must: ms.must, colors: { green: 90, yellow: 10 } }]));
});
ok('012: colours 75 / 50 added to the stored settings (weights kept, runs twice); saved when green > yellow (whole 0–100); an older app keeps them; non-members blocked');

// ---- 013: 7th criterion "yield"
await db.exec(yieldSql); await db.exec(yieldSql);
ms = (await q(`select value from app_settings where key='match_settings'`))[0].value;
assert.equal(ms.weights.yield, 0); assert.equal(Object.keys(ms.weights).length, 7); assert.deepEqual(ms.colors, { green: 85, yellow: 60 });
await as('authenticated', LEAH, async () => {
  const w7 = { category: 20, area: 25, purpose: 20, size: 15, budget: 15, height: 0, yield: 5 };
  await q('select save_match_settings($1::jsonb)', [{ version: 1, weights: w7, must: ms.must, colors: ms.colors }]);
  assert.equal((await q(`select value from app_settings where key='match_settings'`))[0].value.weights.yield, 5);
  // older app: 6 weights summing to 95 + the stored 5 = 100 → accepted, yield kept
  await q('select save_match_settings($1::jsonb)', [{ version: 1, weights: { category: 20, area: 25, purpose: 20, size: 15, budget: 15, height: 0 }, must: ms.must }]);
  assert.equal((await q(`select value from app_settings where key='match_settings'`))[0].value.weights.yield, 5);
  await fails(() => q('select save_match_settings($1::jsonb)', [{ version: 1, weights: { ...w7, yield: 10 }, must: ms.must }]), /100/);
  await fails(() => q('select save_match_settings($1::jsonb)', [{ version: 1, weights: { ...w7, extra: 0 }, must: ms.must }]));
});
ok('013: "yield" weight added at 0 (runs twice, colours kept); 7 weights saved; an older app (6 weights) keeps the stored yield; sum still 100');

// ---- 014: owner agreement, sharing a property, radius 40 km
const cnt = () => q('select (select count(*)::int from lead_deals) l, (select count(*)::int from owner_deals) o, (select count(*)::int from contacts) c, (select count(*)::int from signing_requests) s');
const before14 = (await cnt())[0];
await db.exec(ownerShareSql); await db.exec(ownerShareSql);
assert.deepEqual((await cnt())[0], before14);
assert.equal((await q(`select count(*)::int n from agreement_templates where kind = 'owner_order' and is_active`))[0].n, 1);
ok('014: runs twice on existing data; nothing deleted; one active owner agreement');

await as('authenticated', LEAH, async () => {
  const c = { phone: '0547555003', name: 'רדיוס', entity_type: 'private' };
  await q('select save_lead_deal($1::jsonb)', [{ contact: c, lat: 31.6, lng: 34.7, radius_m: 40000 }]);
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ contact: c, lat: 31.6, lng: 34.7, radius_m: 40500 }]));
  await fails(() => q('select save_lead_deal($1::jsonb)', [{ contact: c, lat: 31.6, lng: 34.7, radius_m: 400 }]));
});
ok('014: a lead radius up to 40 km is saved; above 40 km or under 500 m refused');

const ilDate = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
const in3m = (() => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date()).map(x => [x.type, +x.value]));
  const d = new Date(Date.UTC(p.year, p.month - 1 + 3, p.day)); if (d.getUTCDate() !== p.day) d.setUTCDate(0); return ilDate(d); })();
let o1, o2;
const oRent = '55555555-5555-4555-8555-555555555552';   // the rent property saved in the 011 test
await as('authenticated', LEAH, async () => {
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: oRent, kind: 'owner_order' }]), /דמי תיווך/);
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: oRent, kind: 'owner_order', fee_value: 0 }]), /דמי תיווך/);
  const leads = (await q('select count(*)::int n from lead_deals'))[0].n;
  o1 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: oRent, kind: 'owner_order', fee_value: 1.5, price: 8000 }]))[0].r;
  const own = (await q('select contact_id from owner_deals where id=$1', [oRent]))[0].contact_id;
  assert.equal(o1.contact_id, own); assert.equal(o1.lead_id, null); assert.equal((await q('select count(*)::int n from lead_deals'))[0].n, leads, 'an owner is not a lead');
  const row = (await q('select teaser_snapshot t, fee_value::float f, agreement_no from signing_requests where id=$1', [o1.id]))[0];
  assert.equal(row.t.monthly_rent, 8000); assert.equal(row.f, 1.5);
  const prev = (await q(`select max(agreement_no) m from signing_requests where id <> $1`, [o1.id]))[0].m;
  assert.equal(row.agreement_no, prev + 1);
  // a sale property: sale words, % fee
  const sale = (await q(`select id from owner_deals where deal_kind = 'sale' limit 1`))[0].id;
  o2 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: sale, kind: 'owner_order', fee_value: 2 }]))[0].r;
});
await as('service_role', null, async () => {
  const g = (await q('select signing_public_get($1) r', [o1.token]))[0].r;
  assert.equal(g.kind, 'owner_order'); assert.equal(g.title, 'הסכם הזמנת שירותי תיווך להשכרת נכס');
  const addr = (await q('select address from owner_deals where id=$1', [oRent]))[0].address;
  assert.equal(g.address, addr); assert.equal(g.signer.name, 'בעלים קטגוריה'); assert.equal(g.signer.phone, '054-7555002');
  assert.ok(!/\{\{/.test(g.body), 'no placeholder left');
  assert.ok(g.body.includes('בהשכרה: סך של 1.5 חודשי שכירות'));
  assert.ok(g.body.includes('למציאת שוכרים לנכס') && g.body.includes('לצורך השכרה של הנכס'));
  assert.ok(g.body.includes(`מספר ${g.agreement_no} מיום ${ilDate(new Date())}`), 'page 2 points to this order and its date');
  assert.ok(g.body.includes(`מיום ${ilDate(new Date())} ועד ליום ${in3m}`), 'exclusivity: 3 months from the signing date');
  assert.match(g.body, /\n## הסכם הזמנת שירותי תיווך בבלעדיות\n1\. /);
  const s = (await q('select signing_public_get($1) r', [o2.token]))[0].r;
  assert.equal(s.title, 'הסכם הזמנת שירותי תיווך למכירת נכס');
  assert.ok(s.body.includes('במכירה: סך של 2% מהמחיר הכולל של הנכס') && s.body.includes('למציאת קונים') && !/שוכר|השכר/.test(s.body));
  const b = (await q('select signing_public_begin($1) r', [o1.token]))[0].r;
  assert.equal(b.title, g.title); assert.equal(b.body, g.body); assert.equal(b.contact.phone, '054-7555002');
  await q('select signing_public_complete($1::jsonb)', [{ id: o1.id, signed_at: new Date().toISOString(), full_name: 'בעלים קטגוריה', id_number: '515555555',
    home_address: 'הרצל 3, אשדוד', signature_png_path: 'a', pdf_path: 'b', pdf_sha256: 'c', ip: '1', user_agent: 'u' }]);
  assert.equal((await q(`select title from notifications where signing_request_id=$1 and type='signing_signed'`, [o1.id]))[0].title, 'בעלים קטגוריה חתם/ה על הסכם הבעלים');
  assert.equal((await q('select signing_public_notify_info($1) r', [o1.id]))[0].r.kind_label, 'הסכם בעלים');
});
await q(`update signing_requests set signed_at = now() - interval '5 days' where id=$1`, [o1.id]);
await as('service_role', null, async () => {
  const g = (await q('select signing_public_get($1) r', [o1.token]))[0].r;
  const d5 = new Date(Date.now() - 5 * 864e5);
  assert.ok(g.body.includes(`מיום ${ilDate(d5)}`), 'once signed, the dates are the signing date');
});
ok('014: owner agreement — fee required; signed by the property\'s owner (no lead); numbering continues; owner sees address + own name/phone; rent / sale wording; fee line; page 2 → this order, exclusivity 3 months from the signing date; "חתם/ה על הסכם הבעלים"');

let sh1, sh2;
const photoId = '6a6a6a6a-6a6a-4a6a-8a6a-6a6a6a6a6a6a';
await as('authenticated', LEAH, async () => {
  await q('select set_deal_photos($1, $2, $3::jsonb)', ['owner', oRent, [{ path: `${oRent}/${photoId}.jpg`, thumb: `${oRent}/${photoId}_t.jpg`, w: 10, h: 10 },
    { path: `${oRent}/7b7b7b7b-7b7b-4b7b-8b7b-7b7b7b7b7b7b.jpg`, thumb: `${oRent}/7b7b7b7b-7b7b-4b7b-8b7b-7b7b7b7b7b7b_t.jpg`, w: 10, h: 10 }]]);
  const lead = (await q(`select id, contact_id from lead_deals where not is_draft limit 1`))[0];
  sh1 = (await q('select share_create($1::jsonb) r', [{ owner_deal_id: oRent, lead_id: lead.id, photos: [`${oRent}/${photoId}.jpg`] }]))[0].r;
  assert.equal(sh1.lead_id, lead.id); assert.equal(sh1.draft_created, false); assert.ok(/^[A-Za-z0-9_-]{40,60}$/.test(sh1.token));
  await fails(() => q('select share_create($1::jsonb)', [{ owner_deal_id: oRent, lead_id: lead.id, photos: ['other/x.jpg'] }]), /לא שייכת/);
  sh2 = (await q('select share_create($1::jsonb) r', [{ owner_deal_id: oRent, contact: { phone: '0547555004', name: 'מתעניין משיתוף' }, photos: [] }]))[0].r;
  assert.equal(sh2.draft_created, true);
  const l = (await q('select is_draft, notes from lead_deals where id=$1', [sh2.lead_id]))[0];
  assert.equal(l.is_draft, true); assert.match(l.notes, /נוצר משיתוף נכס/);
  const rows = await q('select lead_deal_id, photos from property_shares order by created_at');
  assert.equal(rows.length, 2); assert.deepEqual(rows[0].photos, [{ path: `${oRent}/${photoId}.jpg`, thumb: `${oRent}/${photoId}_t.jpg` }]);
});
await q(`update owner_deals set address = 'הנרקיסים 12, קריית גת', description = 'חזית לרחוב, חניה פרטית' where id=$1`, [oRent]);
const o14 = (await q('select address, description, c.name from owner_deals d join contacts c on c.id = d.contact_id where d.id=$1', [oRent]))[0];
const parts14 = (await q('select address_parts($1) p', [o14.address]))[0].p;
await as('service_role', null, async () => {
  const g = (await q('select share_public_get($1) r', [sh1.token]))[0].r;
  assert.equal(g.state, 'open'); assert.deepEqual(g.photos, [`${oRent}/${photoId}.jpg`]);
  assert.deepEqual(Object.keys(g.property).sort(), ['built_sqm', 'deal_kind', 'plot_sqm', 'price', 'purpose']);
  const o = o14, flat = JSON.stringify(g);
  for (const part of parts14) assert.ok(!flat.includes(part), 'share leaks address part ' + part);
  assert.ok(!flat.includes(o.name), 'share leaks the owner name');
  if (o.description) assert.ok(!flat.includes(o.description));
  assert.ok((await q('select first_opened_at from property_shares where token=$1', [sh1.token]))[0].first_opened_at);
  assert.equal((await q('select share_public_get($1) r', ['nope']))[0].r.state, 'not_found');
});
await q(`update owner_deals set status = 'closed', closed_at = now() where id=$1`, [oRent]);
await as('service_role', null, async () => assert.equal((await q('select share_public_get($1) r', [sh1.token]))[0].r.state, 'closed'));
await as('authenticated', LEAH, () => fails(() => q('select share_create($1::jsonb)', [{ owner_deal_id: oRent, lead_id: sh1.lead_id }]), /בארכיון/));
await q(`update owner_deals set status = 'active', closed_at = null where id=$1`, [oRent]);
for (const role of ['anon', 'authenticated']) {
  await as(role, role === 'anon' ? null : LEAH, () => fails(() => q('select share_public_get($1)', [sh1.token]), /denied/));
  await as(role, role === 'anon' ? null : OTHER, async () => {
    await fails(() => q('select share_create($1::jsonb)', [{ owner_deal_id: oRent, lead_id: sh1.lead_id }]));
    assert.equal((await q('select * from property_shares').catch(() => [])).length, 0);
  });
}
ok('014: share — existing lead or a new phone (→ draft lead); only the property\'s own photos; public page gets purpose / size / deal / price + chosen photos, no address part, no owner name, no description; marks opened; archived property → closed and cannot be shared; closed to anon, non-members and Leah\'s login');

// ---- 015: owner agreement only on an active property; rent fee up to 12 months; "חודש שכירות אחד"
const fixesSql = readFileSync(new URL('../supabase/015_owner_fixes.sql', import.meta.url), 'utf8');
const before15 = (await cnt())[0];
await db.exec(fixesSql); await db.exec(fixesSql);
assert.deepEqual((await cnt())[0], before15);
let o3;
await as('authenticated', LEAH, async () => {
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: oRent, kind: 'owner_order', fee_value: 13 }]), /עד 12/);
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: oRent, kind: 'owner_order' }]), /דמי תיווך/);
  o3 = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: oRent, kind: 'owner_order', fee_value: 1 }]))[0].r;
  assert.ok(o3.token);
  await fails(() => q('select signing_create_014($1::jsonb)', [{ owner_deal_id: oRent, kind: 'owner_order', fee_value: 1 }]), /denied/);
});
await as('authenticated', OTHER, () => fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: oRent, kind: 'owner_order', fee_value: 1 }])));
await as('service_role', null, async () => {
  const g = (await q('select signing_public_get($1) r', [o3.token]))[0].r;
  assert.equal(g.state, 'open'); assert.ok(g.body.includes('בהשכרה: סך של חודש שכירות אחד'), 'one month, in words');
  assert.ok((await q('select signing_public_get($1) r', [o2.token]))[0].r.body.includes('במכירה: סך של 2%'), 'sale fee unchanged');
});
await q(`update owner_deals set status = 'closed', closed_at = now() where id=$1`, [oRent]);
await as('authenticated', LEAH, () => fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: oRent, kind: 'owner_order', fee_value: 1 }]), /אינו פעיל/));
await as('service_role', null, async () => {
  assert.equal((await q('select signing_public_begin($1) r', [o3.token]))[0].r.state, 'cancelled', 'a closed property cannot be signed');
  assert.equal((await q('select signing_public_get($1) r', [o3.token]))[0].r.state, 'cancelled');
  assert.equal((await q('select signing_public_get($1) r', [o1.token]))[0].r.state, 'signed', 'a signed agreement stays signed');
});
await q(`update owner_deals set status = 'active', closed_at = null where id=$1`, [oRent]);
ok('015: runs twice; rent fee above 12 months refused; 1 month → "חודש שכירות אחד"; sale unchanged; no owner agreement for a closed property, and an open link to one is cancelled; signed stays signed; the old function is not callable');

// ---- 016: optional email on the shared contact
const emailSql = readFileSync(new URL('../supabase/016_contact_email.sql', import.meta.url), 'utf8');
const before16 = (await cnt())[0];
await db.exec(emailSql); await db.exec(emailSql);
assert.deepEqual((await cnt())[0], before16);
await as('authenticated', LEAH, async () => {
  const mail = async (ph) => (await q('select email from contacts where phone=$1', [ph]))[0].email;
  const base = { id: '66666666-6666-4666-8666-666666666661', contact: { phone: '0547666001', name: 'מתעניין מייל', entity_type: 'private', email: '  Dana.Levi@Gmail.COM ' } };
  await q('select save_lead_deal($1::jsonb)', [base]);
  assert.equal(await mail('054-7666001'), 'dana.levi@gmail.com', 'trimmed + lower case');
  // an older app (no email key) keeps it
  await q('select save_lead_deal($1::jsonb)', [{ id: base.id, contact: { phone: '0547666001', name: 'מתעניין מייל', entity_type: 'private' } }]);
  assert.equal(await mail('054-7666001'), 'dana.levi@gmail.com');
  // a doubtful address is still saved (the app only warns)
  await q('select save_lead_deal($1::jsonb)', [{ ...base, contact: { ...base.contact, email: 'dana@gmial' } }]);
  assert.equal(await mail('054-7666001'), 'dana@gmial');
  // empty clears
  await q('select save_lead_deal($1::jsonb)', [{ ...base, contact: { ...base.contact, email: '' } }]);
  assert.equal(await mail('054-7666001'), null);
  // owner: same shared contact field
  await q('select save_owner_deal($1::jsonb)', [{ id: '66666666-6666-4666-8666-666666666662', v: 1, contact: { phone: '0547666002', name: 'בעלים מייל', entity_type: 'private', email: 'owner@walla.co.il' },
    built_sqm: 100, deal_kind: 'rent', asking_price: 5000 }]);
  assert.equal(await mail('054-7666002'), 'owner@walla.co.il');
});
await as('authenticated', OTHER, () => fails(() => q('select save_lead_deal($1::jsonb)', [{ contact: { phone: '0547666003', name: 'x', email: 'a@b.co' } }])));
ok('016: runs twice; email trimmed + lower case; kept when an older app does not send it; a doubtful address is saved; empty clears; owners too; non-members refused');

// ---- 017: "הערכת שווי (מסחרי)" prices in app_settings
const priceSql = readFileSync(new URL('../supabase/017_price_estimate.sql', import.meta.url), 'utf8');
const before17 = (await cnt())[0];
await db.exec(priceSql); await db.exec(priceSql);
assert.deepEqual((await cnt())[0], before17);
assert.deepEqual((await q(`select value from app_settings where key = 'price_estimate'`))[0].value, { built_per_sqm: 4000, plot_per_dunam: 3800000 });
await as('authenticated', LEAH, async () => {
  const r = (await q('select save_price_estimate($1::jsonb) r', [{ built_per_sqm: 4500.4, plot_per_dunam: 4000000 }]))[0].r;
  assert.deepEqual(r, { built_per_sqm: 4500, plot_per_dunam: 4000000 });
  assert.deepEqual((await q(`select value from app_settings where key = 'price_estimate'`))[0].value, r, 'Leah reads it back');
  await fails(() => q('select save_price_estimate($1::jsonb)', [{ built_per_sqm: -1, plot_per_dunam: 1 }]), /לא סביר/);
  await fails(() => q('select save_price_estimate($1::jsonb)', [{ built_per_sqm: '4000', plot_per_dunam: 1 }]), /מספרים/);
  await q(`update app_settings set value = '{}' where key = 'price_estimate'`).catch(() => {});   // only through the function
  assert.deepEqual((await q(`select value from app_settings where key = 'price_estimate'`))[0].value, r, 'a direct write changes nothing');
});
await db.exec(priceSql);
assert.equal((await q(`select value->>'built_per_sqm' v from app_settings where key = 'price_estimate'`))[0].v, '4500', 'running 017 again keeps Leah\'s prices');
await as('authenticated', OTHER, () => fails(() => q('select save_price_estimate($1::jsonb)', [{ built_per_sqm: 1, plot_per_dunam: 1 }])));
ok('017: runs twice; defaults 4,000 / 3,800,000; Leah saves whole shekels, reads them back; negative / text refused; no direct writes; a rerun keeps her prices; non-members refused');

// ---- 018: במו״מ, several purposes, project, manual value, client address, birthday, documents
const r9Sql = readFileSync(new URL('../supabase/018_round9.sql', import.meta.url), 'utf8');
await db.exec(`alter table storage.objects add column if not exists metadata jsonb`);
const before18 = (await cnt())[0];
await db.exec(r9Sql); await db.exec(r9Sql);
assert.deepEqual((await cnt())[0], before18);
const pIds = (await q(`select id, value from option_lists where list_key = 'owner_purpose' and not hidden order by sort limit 2`));
assert.equal(pIds.length, 2);
const oRentPurp = (await q('select purpose_id, purpose_ids from owner_deals where id=$1', [oRent]))[0];
assert.deepEqual(oRentPurp.purpose_ids, oRentPurp.purpose_id ? [oRentPurp.purpose_id] : [], 'backfilled from purpose_id');
ok('018: runs twice; nothing deleted; owner purpose_ids backfilled');

const o18 = '77777777-7777-4777-8777-777777777771', l18 = '77777777-7777-4777-8777-777777777772';
const ownerC = { phone: '0547777001', name: 'חברה פרויקט', entity_type: 'company', company_name: 'יזמות בע"מ' };
await as('authenticated', LEAH, async () => {
  const save = (p) => q('select save_owner_deal($1::jsonb)', [{ id: o18, v: 2, contact: ownerC, built_sqm: 500, plot_sqm: 1000, deal_kind: 'sale', asking_price: 6000000, ...p }]);
  const row = async () => (await q('select purpose_id, purpose_ids, project_name, value_override::float v from owner_deals where id=$1', [o18]))[0];
  await save({ purpose_id: pIds[1].id, purpose_ids: [pIds[1].id, pIds[0].id, pIds[1].id], project_name: '  מגדל   הים ', value_override: 7000000 });
  let r = await row();
  assert.deepEqual(r.purpose_ids, [pIds[1].id, pIds[0].id], 'order kept, duplicates removed'); assert.equal(r.purpose_id, pIds[1].id, 'purpose_id = the first');
  assert.equal(r.project_name, 'מגדל הים', 'trimmed, spaces collapsed'); assert.equal(r.v, 7000000);
  // an older app (only purpose_id, no new keys): same first purpose keeps the others, project + value kept
  await save({ purpose_id: pIds[1].id }); r = await row();
  assert.deepEqual(r.purpose_ids, [pIds[1].id, pIds[0].id]); assert.equal(r.project_name, 'מגדל הים'); assert.equal(r.v, 7000000);
  await save({ purpose_id: pIds[0].id }); r = await row();
  assert.deepEqual(r.purpose_ids, [pIds[0].id], 'a different first purpose replaces them');
  await save({ purpose_id: null, purpose_ids: [], project_name: '   ', value_override: null }); r = await row();
  assert.deepEqual(r.purpose_ids, []); assert.equal(r.purpose_id, null); assert.equal(r.project_name, null); assert.equal(r.v, null);
  await save({ value_override: -5 }); assert.equal((await row()).v, null, 'a non-positive value is not stored');
  await fails(() => save({ purpose_ids: ['00000000-0000-4000-8000-000000000000'] }));
  // share + signing show all purposes
  await save({ purpose_id: pIds[0].id, purpose_ids: [pIds[0].id, pIds[1].id] });
  const lead = (await q(`select id from lead_deals where not is_draft limit 1`))[0];
  const sh = (await q('select share_create($1::jsonb) r', [{ owner_deal_id: o18, lead_id: lead.id, photos: [] }]))[0].r;
  assert.equal((await q('select snapshot->>\'purpose\' p from property_shares where id=$1', [sh.id]))[0].p, `${pIds[0].value}, ${pIds[1].value}`);
  const sg = (await q('select signing_create($1::jsonb) r', [{ owner_deal_id: o18, kind: 'owner_order', fee_value: 2 }]))[0].r;
  assert.equal((await q('select teaser_snapshot->>\'purpose\' p from signing_requests where id=$1', [sg.id]))[0].p, `${pIds[0].value}, ${pIds[1].value}`);
  await fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: oRent, kind: 'owner_order', fee_value: 13 }]), /עד 12/);
  await fails(() => q('select share_create_014($1::jsonb)', [{ owner_deal_id: o18, lead_id: lead.id }]), /denied/);
  await fails(() => q('select owner_purposes_text($1)', [o18]), /denied/);
});
await q(`update owner_deals set status = 'closed', closed_at = now() where id=$1`, [o18]);
await as('authenticated', LEAH, () => fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: o18, kind: 'owner_order', fee_value: 1 }]), /אינו פעיל/));
await q(`update owner_deals set status = 'active', closed_at = null where id=$1`, [o18]);
ok('018: owner purposes — order kept, purpose_id = first; older app keeps / replaces like 008; project trimmed; manual value; blanks clear; share + signing snapshots list all purposes; 015 checks (rent fee, closed property) still apply; old functions not callable');

await as('authenticated', LEAH, async () => {
  const c = { phone: '0547777002', name: 'מתעניין כתובת', entity_type: 'private' };
  const save = (cx) => q('select save_lead_deal($1::jsonb)', [{ id: l18, contact: { ...c, ...cx } }]);
  const get = async () => (await q(`select address, address_city, address_lat, address_lng, birth_day, birth_month, birth_year, email from contacts where phone='054-7777002'`))[0];
  await save({ address: ' הרצל 5, אשדוד ', address_city: 'אשדוד', address_lat: 31.8, address_lng: 34.65, birth_day: 29, birth_month: 2, birth_year: null, email: 'a@b.co' });
  let r = await get();
  assert.deepEqual([r.address, r.address_city, r.address_lat, r.address_lng, r.birth_day, r.birth_month, r.birth_year], ['הרצל 5, אשדוד', 'אשדוד', 31.8, 34.65, 29, 2, null]);
  await save({}); r = await get();   // an older app / an untouched field: nothing sent → kept
  assert.equal(r.address, 'הרצל 5, אשדוד'); assert.equal(r.birth_month, 2); assert.equal(r.email, 'a@b.co');
  // owner form never sends the address
  await q('select save_owner_deal($1::jsonb)', [{ v: 2, contact: { ...c, birth_day: 3, birth_month: 4, birth_year: 1980 }, deal_kind: 'rent' }]);
  r = await get(); assert.equal(r.address, 'הרצל 5, אשדוד'); assert.deepEqual([r.birth_day, r.birth_month, r.birth_year], [3, 4, 1980]);
  await save({ address: 'רק טקסט', address_city: 'x', address_lat: 'abc', address_lng: 34.7 }); r = await get();
  assert.deepEqual([r.address, r.address_lat, r.address_lng], ['רק טקסט', null, null], 'no valid point → text only');
  await save({ address: 'לונדון', address_city: 'London', address_lat: 51.5, address_lng: -0.1 }); r = await get();
  assert.equal(r.address_lat, null, 'a point outside Israel is not stored');
  await save({ address: '', address_city: 'אשדוד', address_lat: 31.8, address_lng: 34.65, birth_month: null }); r = await get();
  assert.deepEqual([r.address, r.address_city, r.address_lat, r.birth_day, r.birth_month, r.birth_year], [null, null, null, null, null, null], 'empty clears all');
  await fails(() => save({ birth_day: 29, birth_month: 2, birth_year: 2023 }), /check/);
  await fails(() => save({ birth_day: 31, birth_month: 4 }), /check/);
  await fails(() => save({ birth_day: 5, birth_month: 13 }), /check/);
  await save({ birth_day: 29, birth_month: 2, birth_year: 2024 });
  await fails(() => save({ birth_day: null, birth_month: 5 }), /check/);
});
ok('018: client address + birthday on the shared contact — saved, kept when not sent (older app, owner form), text-only without a valid point in Israel, empty clears; 29/2 only without a year or in a leap year; impossible dates refused');

await as('authenticated', LEAH, async () => {
  const lead = (await q(`select id from lead_deals where not is_draft limit 1`))[0].id;
  const t1 = (await q('select progress_match($1, $2) t', [lead, o18]))[0].t;
  const t2 = (await q('select progress_match($1, $2) t', [lead, o18]))[0].t;
  assert.equal(+t1, +t2, 'the first date is kept');
  await q('select dismiss_match($1, $2, $3)', [lead, o18, 'מחיר']);
  assert.equal((await q('select count(*)::int n from match_progress'))[0].n, 1, 'dismissing keeps the progress row');
  await q('select restore_match($1, $2)', [lead, o18]);
  await q('select unprogress_match($1, $2)', [lead, o18]);
  assert.equal((await q('select count(*)::int n from match_progress'))[0].n, 0);
  const old = new Date(Date.now() - 20 * 864e5).toISOString();
  assert.equal(+(await q('select progress_match($1, $2, $3) t', [lead, o18, old]))[0].t, +new Date(old), 'undo restores the original date');
  await fails(() => q('select progress_match($1, $2, $3)', [lead, o18, new Date(Date.now() + 864e5).toISOString()]), /תאריך/);
  await fails(() => q('select progress_match($1, $2, $3)', [lead, o18, '2001-01-01']), /תאריך/);
  await fails(() => q('insert into match_progress values ($1, $2, now())', [lead, oRent]));
});
for (const role of ['anon', 'authenticated']) await as(role, role === 'anon' ? null : OTHER, async () => {
  await fails(() => q('select progress_match($1, $2)', [l18, o18]));
  assert.equal((await q('select * from match_progress').catch(() => [])).length, 0);
});
ok('018: במו״מ — first date kept; dismiss keeps it (restore brings it back); unmark; undo restores a past date, future / very old refused; no direct writes; closed to anon and non-members');

const docPath = (n) => `${o18}/8c8c8c8c-8c8c-4c8c-8c8c-8c8c8c8c8c8${n}.pdf`;
await as('authenticated', LEAH, async () => {
  await fails(() => q('select doc_add($1::jsonb)', [{ owner_deal_id: o18, path: docPath(1), name: 'מצגת.pdf' }]), /לא הועלה/);
  await q(`insert into storage.objects (bucket_id, name, metadata) values ('deal-docs', $1, '{"size": 1048576}')`, [docPath(1)]);
  const d = (await q('select doc_add($1::jsonb) r', [{ owner_deal_id: o18, path: docPath(1), name: 'מצגת\nנכס.pdf', size: 1 }]))[0].r;
  assert.equal(d.size_bytes, 1048576, 'size from storage, not from the app'); assert.equal(d.name, 'מצגת נכס.pdf');
  await fails(() => q('select doc_add($1::jsonb)', [{ owner_deal_id: o18, path: `${o18}/x.exe` }]), /סוג קובץ/);
  await fails(() => q('select doc_add($1::jsonb)', [{ owner_deal_id: o18, path: `${oRent}/8c8c8c8c-8c8c-4c8c-8c8c-8c8c8c8c8c81.pdf` }]), /סוג קובץ/);
  await fails(() => q('select doc_add($1::jsonb)', [{ owner_deal_id: o18, path: `${o18}/../${docPath(1)}` }]), /סוג קובץ/);
  await q(`insert into storage.objects (bucket_id, name, metadata) values ('deal-docs', $1, '{"size": 30000000}')`, [docPath(2)]);
  await fails(() => q('select doc_add($1::jsonb)', [{ owner_deal_id: o18, path: docPath(2), name: 'big.pdf' }]), /25MB/);
  await q(`delete from storage.objects where name=$1`, [docPath(2)]);
  assert.equal((await q('select count(*)::int n from storage.objects where name=$1', [docPath(2)]))[0].n, 0, 'an unregistered file can be deleted');
  assert.equal((await q('delete from storage.objects where name=$1 returning id', [docPath(1)])).length, 0, 'a registered file cannot be deleted');
  for (let i = 0; i < 9; i++) {
    const pth = `${o18}/9d9d9d9d-9d9d-4d9d-8d9d-9d9d9d9d9d9${i}.docx`;
    await q(`insert into storage.objects (bucket_id, name, metadata) values ('deal-docs', $1, '{"size": 10}')`, [pth]);
    await q('select doc_add($1::jsonb)', [{ owner_deal_id: o18, path: pth, name: `d${i}.docx` }]);
  }
  const p11 = `${o18}/9d9d9d9d-9d9d-4d9d-8d9d-9d9d9d9d9da0.pptx`;
  await q(`insert into storage.objects (bucket_id, name, metadata) values ('deal-docs', $1, '{"size": 10}')`, [p11]);
  await fails(() => q('select doc_add($1::jsonb)', [{ owner_deal_id: o18, path: p11, name: 'x.pptx' }]), /עד 10/);
  assert.equal((await q('select doc_remove($1) p', [d.id]))[0].p, docPath(1));
  assert.equal((await q('delete from storage.objects where name=$1 returning id', [docPath(1)])).length, 1, 'after doc_remove the file can be deleted');
  await fails(() => q('insert into property_documents (owner_deal_id, path, name, size_bytes) values ($1, $2, $3, 1)', [o18, docPath(3), 'x']));
});
assert.equal((await q(`select public from storage.buckets where id = 'deal-docs'`))[0].public, false);
for (const role of ['anon', 'authenticated']) await as(role, role === 'anon' ? null : OTHER, async () => {
  assert.equal((await q('select * from property_documents').catch(() => [])).length, 0);
  assert.equal((await q(`select * from storage.objects where bucket_id = 'deal-docs'`).catch(() => [])).length, 0);
  await fails(() => q(`insert into storage.objects (bucket_id, name) values ('deal-docs', $1)`, [`${o18}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.pdf`]));
});
await as('authenticated', LEAH, async () => {
  await fails(() => q(`insert into storage.objects (bucket_id, name) values ('deal-docs', $1)`, [`${o18}/x.exe`]), /row-level security/);
  await fails(() => q(`insert into storage.objects (bucket_id, name) values ('deal-docs', $1)`, ['loose.pdf']), /row-level security/);
  await fails(() => q('select doc_add($1::jsonb)', [{ owner_deal_id: o18, path: docPath(4) }]));
});
await as('service_role', null, async () => {
  const lead = (await q(`select token from property_shares where owner_deal_id=$1 limit 1`, [o18]))[0];
  assert.ok(!JSON.stringify((await q('select share_public_get($1) r', [lead.token]))[0].r).includes('.docx'), 'documents never on the share page');
});
ok('018: documents — registered only when the file is really in the private bucket; size from storage (≤ 25MB); exact path of this property, pdf / ppt(x) / doc(x) only; up to 10 per property; a registered file cannot be deleted, after removal it can; no direct writes; hidden from anon and non-members; never on the share page');

// ── 019: "היום" — call log, marks, reminder settings ──
const todaySql = readFileSync(new URL('../supabase/019_today.sql', import.meta.url), 'utf8');
const before19 = (await cnt())[0];
await db.exec(todaySql); await db.exec(todaySql);
assert.deepEqual((await cnt())[0], before19);
const goLive = (await q(`select value from app_settings where key = 'today'`))[0].value;
assert.deepEqual({ ...goLive, go_live: 'x' }, { lead: 30, owner: 14, deadline: [14, 7, 3], excl: [14, 7, 3], go_live: 'x' });
assert.match(goLive.go_live, /^\d{4}-\d\d-\d\d$/);
ok('019: runs twice; nothing deleted; settings seeded with go_live = the day it ran');

const cid = (await q(`select contact_id from lead_deals where not is_draft limit 1`))[0].contact_id;
const day = (n) => (n >= 0 ? new Date(Date.now() + n * 864e5) : new Date(Date.now() - -n * 864e5)).toISOString().slice(0, 10);
let oldFu = null;
await as('authenticated', LEAH, async () => {
  const save = async (p) => (await q('select call_save($1::jsonb) r', [{ contact_id: cid, type: 'שיחה', ...p }]))[0].r;
  const open = async () => (await q('select id, fu_what from contact_calls where contact_id=$1 and fu_date is not null and fu_closed_at is null', [cid]));
  const a = await save({ text: '  מעוניין  ', fu_date: day(3), fu_what: 'לשלוח מחיר' });
  assert.equal(a.text, 'מעוניין'); assert.equal((await open()).length, 1);
  const b = await save({ type: 'בוצע', text: 'יום הולדת', closes_fu: false });
  assert.equal((await open())[0].id, a.id, 'closes_fu = false keeps the follow-up');
  const c = await save({ text: 'דיברנו', fu_date: day(7), fu_what: 'לבדוק' });
  assert.deepEqual((await open()).map(x => x.id), [c.id], 'a new follow-up replaces the open one');
  await save({ text: 'עוד שיחה' });
  assert.equal((await open()).length, 0, 'a new summary closes the open follow-up');
  await q('select call_close_fu($1, false)', [c.id]); assert.equal((await open())[0].id, c.id, 'undo of ✓ reopens it');
  const still = (await q('select call_close_fu($1, false) r', [a.id]))[0].r;
  assert.equal(still?.id ?? null, null, 'undo while another follow-up is open: left closed, no error'); assert.deepEqual((await open()).map(x => x.id), [c.id]);
  const e = await save({ id: c.id, text: 'דיברנו (עודכן)', fu_date: day(7), fu_what: 'לבדוק' });
  assert.equal(e.fu_closed_at, null); assert.equal(e.text, 'דיברנו (עודכן)');
  const ae = await save({ id: a.id, text: 'מעוניין מאוד', fu_date: day(3), fu_what: 'לשלוח מחיר' });
  assert.ok(ae.fu_closed_at, 'an old, closed follow-up stays closed when its text is fixed');
  assert.deepEqual((await open()).map(x => x.id), [c.id], '... and the open follow-up is not touched');
  oldFu = a.id;
  await save({ id: c.id, text: 'בלי פולואפ', fu_date: null, fu_what: 'נשאר?' });
  assert.equal((await q('select fu_what from contact_calls where id=$1', [c.id]))[0].fu_what, null, 'no date → no "what"');
  await fails(() => save({ fu_date: day(-5) }), /תאריך/);
  await fails(() => save({ fu_date: day(800) }), /תאריך/);
  await fails(() => save({ type: 'מייל' }), /check/);
  await fails(() => save({ contact_id: '00000000-0000-4000-8000-000000000000' }), /לא נמצא/);
  const other = (await q(`select id from contacts where id <> $1 limit 1`, [cid]))[0].id;
  await fails(() => save({ id: a.id, contact_id: other }), /לא נמצא/);
  const del = (await q('select call_delete($1) r', [b.id]))[0].r;
  assert.equal(del.id, b.id); assert.equal((await q('select count(*)::int n from contact_calls where id=$1', [b.id]))[0].n, 0);
  await q('select call_restore($1::jsonb)', [del]);
  assert.equal((await q('select text from contact_calls where id=$1', [b.id]))[0].text, 'יום הולדת', 'undo of delete puts it back as it was');
  await q('select call_restore($1::jsonb)', [del]);   // twice: no error, no copy
  await fails(() => q(`insert into contact_calls (contact_id, type) values ($1, 'שיחה')`, [cid]));

  const mk = async (p) => (await q('select mark_set($1::jsonb) r', [p]))[0].r;
  await mk({ key: `bday:${cid}:2026`, status: 'done', label: 'יום הולדת', contact_id: cid });
  await mk({ key: `bday:${cid}:2026`, status: 'snoozed', until: day(1), label: 'יום הולדת', contact_id: cid });
  const m = (await q('select status, until::text u from today_marks where key=$1', [`bday:${cid}:2026`]))[0];
  assert.deepEqual([m.status, m.u], ['snoozed', day(1)], 'set again = replaced');
  await fails(() => mk({ key: `bday:${cid}:2026`, status: 'snoozed', until: day(-1) }), /תאריך/);
  await fails(() => mk({ key: `bday:${cid}:2026`, status: 'snoozed' }), /תאריך/);
  await fails(() => mk({ key: 'x:<script>', status: 'done' }), /check/);
  await fails(() => mk({ key: `deadline:${'a'.repeat(300)}`, status: 'done' }), /check/);
  await fails(() => mk({ key: `sign:${cid}`, status: 'maybe' }), /check/);
  await q('select mark_clear($1)', [`bday:${cid}:2026`]);
  assert.equal((await q('select count(*)::int n from today_marks'))[0].n, 0);
  // ✓ all or nothing: a bad mark rolls back the call-log line too; undo removes both
  const nCalls = async () => (await q('select count(*)::int n from contact_calls where contact_id=$1', [cid]))[0].n;
  const before = await nCalls();
  await fails(() => q('select today_done($1::jsonb)', [{ call: { contact_id: cid, type: 'בוצע', closes_fu: false }, marks: [{ key: `nocontact:${cid}:2026-12-01`, status: 'done' }, { key: 'bad key', status: 'done' }] }]));
  assert.equal(await nCalls(), before, 'nothing written when one mark fails');
  const dc = (await q('select today_done($1::jsonb) r', [{ call: { contact_id: cid, type: 'בוצע', closes_fu: false }, marks: [{ key: `nocontact:${cid}:2026-12-01`, status: 'done', contact_id: cid }] }]))[0].r;
  assert.equal(await nCalls(), before + 1); assert.equal((await q('select count(*)::int n from today_marks'))[0].n, 1);
  await q('select today_undo($1::jsonb)', [{ keys: [`nocontact:${cid}:2026-12-01`], call_id: dc.id }]);
  assert.equal(await nCalls(), before); assert.equal((await q('select count(*)::int n from today_marks'))[0].n, 0, 'undo: line and mark gone');
  await fails(() => q(`insert into today_marks (key, status) values ('sign:aa', 'done')`));

  const t = (await q('select save_today_settings($1::jsonb) r', [{ lead: 21, owner: 10, deadline: [20, 10, 2], excl: [30, 14, 7] }]))[0].r;
  assert.equal(t.go_live, goLive.go_live, 'go_live kept'); assert.equal(t.lead, 21);
  for (const bad of [{ lead: 0 }, { lead: 1.5 }, { owner: 400 }, { lead: '30' }, { deadline: [7, 14, 3] }, { deadline: [14, 7] }, { excl: [14, 14, 3] }, { excl: [100, 7, 3] }]) {
    await fails(() => q('select save_today_settings($1::jsonb)', [{ lead: 30, owner: 14, deadline: [14, 7, 3], excl: [14, 7, 3], ...bad }]), /לא תקין|לא תקינות/);
  }
  await q(`update app_settings set value = '{}' where key = 'today'`).catch(() => {});
  assert.equal((await q(`select value->>'lead' v from app_settings where key = 'today'`))[0].v, '21', 'no direct write to the settings');
});
// a summary written weeks ago: its follow-up date is long past, and its text can still be fixed
await db.query('update contact_calls set fu_date = $2 where id = $1', [oldFu, day(-20)]);
await as('authenticated', LEAH, async () => {
  const r = (await q('select call_save($1::jsonb) r', [{ id: oldFu, contact_id: cid, type: 'שיחה', text: 'תיקון', fu_date: day(-20), fu_what: 'לשלוח מחיר' }]))[0].r;
  assert.equal(r.text, 'תיקון');
  await fails(() => q('select call_save($1::jsonb)', [{ id: oldFu, contact_id: cid, type: 'שיחה', fu_date: day(-19) }]), /תאריך/);
});
for (const role of ['anon', 'authenticated']) await as(role, role === 'anon' ? null : OTHER, async () => {
  for (const tbl of ['contact_calls', 'today_marks']) assert.equal((await q(`select * from ${tbl}`).catch(() => [])).length, 0, tbl);
  await fails(() => q('select call_save($1::jsonb)', [{ contact_id: cid, type: 'שיחה' }]));
  await fails(() => q('select mark_set($1::jsonb)', [{ key: `sign:${cid}`, status: 'done' }]));
  await fails(() => q('select save_today_settings($1::jsonb)', [{ lead: 1, owner: 1, deadline: [3, 2, 1], excl: [3, 2, 1] }]));
  await fails(() => q('select call_restore($1::jsonb)', [{ id: '9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a', contact_id: cid, type: 'שיחה' }]));
});
ok('019: call log — text trimmed; one open follow-up per person (a new summary closes it, a ✓ line can keep it, undo reopens); edit; dates / types / contact checked; delete + restore exactly once; marks — replace, snooze needs a future date, key checked; settings validated, go_live kept; no direct writes; closed to anon and non-members');

// ── 020: owner agreement — brokerage only, or exclusivity for 3 / 6 / 9 months from a chosen start ──
{
  const exclSql = readFileSync(new URL('../supabase/020_owner_excl.sql', import.meta.url), 'utf8');
  const before20 = (await cnt())[0];
  await db.exec(exclSql); await db.exec(exclSql);
  assert.deepEqual((await cnt())[0], before20);
  const od = (await q(`select id from owner_deals where deal_kind = 'sale' order by created_at limit 1`))[0].id;
  await db.query(`update owner_deals set status = 'active' where id = $1`, [od]);
  const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(d);
  const dmy = (iso) => iso.split('-').reverse().join('/');
  const addM = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, 1));
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); t.setUTCDate(Math.min(d, last)); return t.toISOString().slice(0, 10); };
  const today = ymd(new Date()), start = ymd(new Date(Date.now() + 10 * 864e5));
  // the wording as the signing page gets it (service side), read in the middle of Leah's session
  const body = async (id) => { await db.exec('reset role;');
    try { return (await q('select signing_body(r, t) b from signing_requests r join agreement_templates t on t.id = r.template_id where r.id = $1', [id]))[0].b; }
    finally { await db.exec('set role authenticated;'); } };
  await as('authenticated', LEAH, async () => {
    const mk = (x) => q('select signing_create($1::jsonb) r', [{ owner_deal_id: od, kind: 'owner_order', fee_value: 2, ...x }]).then(r => r[0].r);
    const six = await mk({ excl_months: 6, excl_start: start });
    const b6 = await body(six.id);
    assert.ok(b6.includes(`לתקופה מיום ${dmy(start)} ועד ליום ${dmy(addM(start, 6))}`), 'exclusivity: chosen start + 6 months');
    assert.ok(b6.includes(`מספר ${six.agreement_no} מיום ${dmy(today)}`), 'the order itself is still dated the signing day');
    const only = await mk({ excl_months: 0 });
    const b0 = await body(only.id);
    assert.ok(!b0.includes('## ') && !b0.includes('בלעדיות'), 'brokerage only: no exclusivity part');
    assert.ok(b0.includes('דמי התיווך המוסכמים'));
    const old = await mk({});   // an app that does not send the choice: the old agreement
    assert.ok((await body(old.id)).includes(`לתקופה מיום ${dmy(today)} ועד ליום ${dmy(addM(today, 3))}`));
    assert.deepEqual((await q('select excl_months, excl_start::text s from signing_requests where id = any($1) order by agreement_no', [[six.id, only.id, old.id]])),
      [{ excl_months: 6, s: start }, { excl_months: 0, s: null }, { excl_months: null, s: null }]);
    await fails(() => mk({ excl_months: 4, excl_start: start }), /3, 6 או 9/);
    await fails(() => mk({ excl_months: 3 }), /תאריך התחלה/);
    await fails(() => mk({ excl_months: 3, excl_start: ymd(new Date(Date.now() - 2 * 864e5)) }), /לפני היום/);
    assert.equal((await mk({ excl_months: 3, excl_start: today })).agreement_no > 0, true, 'today is allowed');
    await fails(() => q('select signing_create_015($1::jsonb)', [{ owner_deal_id: od, kind: 'owner_order', fee_value: 1 }]), /denied/);
  });
  await as('authenticated', OTHER, () => fails(() => q('select signing_create($1::jsonb)', [{ owner_deal_id: od, kind: 'owner_order', fee_value: 1, excl_months: 0 }])));
  await fails(() => q(`update signing_requests set excl_months = 6 where excl_months = 0`), /check/);
  ok('020: owner agreement — brokerage only drops the exclusivity part; 3/6/9 months from a start today or later; older apps get the old wording; checked; members only');
}

// ── 021: an optional extra phone (mobile, 07X or landline) on the shared contact ──
{
  const sql21 = readFileSync(new URL('../supabase/021_phone2.sql', import.meta.url), 'utf8');
  const before21 = (await cnt())[0];
  await db.exec(sql21); await db.exec(sql21);
  assert.deepEqual((await cnt())[0], before21);
  await as('authenticated', LEAH, async () => {
    const p2 = async (ph) => (await q('select phone2, email from contacts where phone=$1', [ph]))[0];
    const base = { id: '66666666-6666-4666-8666-666666666671', contact: { phone: '0547666011', name: 'מתעניין טלפון', entity_type: 'private', email: 'a@b.co', phone2: '+972 031234567' } };
    await q('select save_lead_deal($1::jsonb)', [base]);
    assert.deepEqual(await p2('054-7666011'), { phone2: '03-1234567', email: 'a@b.co' }, 'landline from "+972 0…", email still saved');
    for (const [raw, want] of [['733879012', '073-3879012'], ['+972 52-123-4567', '052-1234567'], ['09-9561234', '09-9561234']]) {
      await q('select save_lead_deal($1::jsonb)', [{ ...base, contact: { ...base.contact, phone2: raw } }]);
      assert.equal((await p2('054-7666011')).phone2, want, raw);
    }
    await q('select save_lead_deal($1::jsonb)', [{ id: base.id, contact: { phone: '0547666011', name: 'מתעניין טלפון', entity_type: 'private' } }]);
    assert.equal((await p2('054-7666011')).phone2, '09-9561234', 'an older app keeps it');
    await fails(() => q('select save_lead_deal($1::jsonb)', [{ ...base, contact: { ...base.contact, phone2: '05-5631234' } }]), /הטלפון הנוסף/);
    await q('select save_lead_deal($1::jsonb)', [{ ...base, contact: { ...base.contact, phone2: null } }]);
    assert.equal((await p2('054-7666011')).phone2, null, 'null clears');
    await q('select save_owner_deal($1::jsonb)', [{ id: '66666666-6666-4666-8666-666666666672', v: 1, contact: { phone: '0547666012', name: 'בעלים טלפון', entity_type: 'private', phone2: '0501112233' },
      built_sqm: 100, deal_kind: 'rent', asking_price: 5000 }]);
    assert.equal((await p2('054-7666012')).phone2, '050-1112233', 'owners too');
  });
  ok('021: runs twice; extra phone normalized (+972 0…, no leading 0, 07X, landline); kept by an older app; a short number refused; null clears; owners too');
}

// ── 022: meetings — save / cancel / undo, done with or without a summary, several "היום" rows at once ──
{
  const sql22 = readFileSync(new URL('../supabase/022_meetings.sql', import.meta.url), 'utf8');
  const before22 = (await cnt())[0];
  await db.exec(sql22); await db.exec(sql22);
  assert.deepEqual((await cnt())[0], before22);
  const MID = '77777777-7777-4777-8777-777777777701', MID2 = '77777777-7777-4777-8777-777777777702';
  let mc;
  await as('authenticated', LEAH, async () => {
    // a new client from the meeting sheet: name + mobile only, as a lead and as an owner
    const nl = (await q('select save_lead_deal($1::jsonb) r', [{ id: '77777777-7777-4777-8777-777777777711', contact: { phone: '0547777011', name: 'לקוח מהיומן', entity_type: 'private' } }]))[0].r;
    const no = (await q('select save_owner_deal($1::jsonb) r', [{ id: '77777777-7777-4777-8777-777777777712', v: 1, contact: { phone: '0547777012', name: 'בעלים מהיומן', entity_type: 'private' } }]))[0].r;
    assert.ok(nl.contact_id && no.contact_id, 'name + phone are enough for a lead and an owner');
    mc = nl.contact_id;
    const save = async (p) => (await q('select meeting_save($1::jsonb) r', [{ id: MID, contact_id: mc, date: day(2), time: '10:30', dur: 60, ...p }]))[0].r;
    const a = await save({ place: '  המשרד  ', note: '' });
    assert.deepEqual([a.time, a.dur, a.place, a.note], ['10:30:00', 60, 'המשרד', null]);
    const b = await save({ time: '11:00', dur: 90 });
    assert.equal(b.id, MID); assert.equal((await q('select count(*)::int n from meetings'))[0].n, 1, 'same id = an edit, not a second meeting');
    for (const bad of [{ date: day(800) }, { date: day(-500) }, { time: '' }, { dur: 0 }, { dur: 900 }, { contact_id: '00000000-0000-4000-8000-000000000000' }])
      await fails(() => save(bad), /לא תקין|לא נמצא/);
    await fails(() => q(`insert into meetings (contact_id, date, time) values ($1, current_date, '10:00')`, [mc]));
    // done without a summary: a "פגישה" line in the call log, the open follow-up closed; undo puts both back
    const fu = (await q('select call_save($1::jsonb) r', [{ contact_id: mc, type: 'שיחה', fu_date: day(5), fu_what: 'לחזור' }]))[0].r;
    const done = (await q('select meeting_done($1::jsonb) r', [{ id: MID, call: { contact_id: mc, type: 'פגישה' } }]))[0].r;
    assert.ok(done.meeting.done_at); assert.equal(done.meeting.call_id, done.call.id); assert.equal(done.call.type, 'פגישה');
    assert.ok((await q('select fu_closed_at from contact_calls where id=$1', [fu.id]))[0].fu_closed_at, 'the meeting closes the open follow-up');
    await fails(() => q('select meeting_done($1::jsonb)', [{ id: MID, call: { contact_id: mc, type: 'פגישה' } }]), /כבר סומנה/);
    await q('select meeting_undone($1::jsonb)', [{ id: MID, reopen_fu: fu.id }]);
    const back = (await q('select done_at, call_id from meetings where id=$1', [MID]))[0];
    assert.deepEqual([back.done_at, back.call_id], [null, null]);
    assert.equal((await q('select count(*)::int n from contact_calls where id=$1', [done.call.id]))[0].n, 0, 'undo removes the line');
    assert.equal((await q('select fu_closed_at from contact_calls where id=$1', [fu.id]))[0].fu_closed_at, null, '... and reopens the follow-up');
    // with a summary + follow-up: becomes the open follow-up (a row of "היום" on that day)
    const s = (await q('select meeting_done($1::jsonb) r', [{ id: MID, call: { contact_id: mc, type: 'פגישה', text: 'ראה את המחסן', fu_date: day(1), fu_what: 'לשלוח הצעה' } }]))[0].r;
    assert.deepEqual([s.call.text, s.call.fu_date, s.call.fu_what], ['ראה את המחסן', day(1), 'לשלוח הצעה']);
    // the meeting's call must be this person's, of type "פגישה", new
    await save({ id: MID2, time: '15:00' });
    for (const call of [{ contact_id: no.contact_id, type: 'פגישה' }, { contact_id: mc, type: 'שיחה' }, { contact_id: mc, type: 'פגישה', id: s.call.id }, null])
      await fails(() => q('select meeting_done($1::jsonb)', [{ id: MID2, call }]), /לא תקינה/);
    // several at once, all or nothing
    const nC = async () => (await q('select count(*)::int n from contact_calls where contact_id=$1', [mc]))[0].n;
    const c0 = await nC();
    await fails(() => q('select bulk_done($1::jsonb)', [{ rows: [{ call: null, marks: [{ key: 'bad key', status: 'done' }] }], meetings: [{ id: MID2, call: { contact_id: mc, type: 'פגישה' } }] }]));
    assert.equal(await nC(), c0); assert.equal((await q('select done_at from meetings where id=$1', [MID2]))[0].done_at, null, 'a bad row rolls back the meeting too');
    const key = `nocontact:${mc}:${day(0)}`;
    const bd = (await q('select bulk_done($1::jsonb) r', [{ rows: [{ call: { contact_id: no.contact_id, type: 'בוצע', closes_fu: false }, marks: [{ key, status: 'done', contact_id: mc }] }],
      meetings: [{ id: MID2, call: { contact_id: mc, type: 'פגישה' } }] }]))[0].r;
    assert.equal(bd.calls.length, 1); assert.equal(bd.meetings.length, 1); assert.ok(bd.meetings[0].meeting.done_at);
    await q('select bulk_undo($1::jsonb)', [{ rows: [{ keys: [key], call_id: bd.calls[0].id }], meetings: [{ id: MID2 }] }]);
    assert.equal((await q('select count(*)::int n from today_marks where key=$1', [key]))[0].n, 0);
    assert.equal((await q('select done_at from meetings where id=$1', [MID2]))[0].done_at, null, 'one undo for all of them');
    // cancel + undo, exactly once; a done meeting keeps its summary line
    const del = (await q('select meeting_delete($1) r', [MID]))[0].r;
    assert.equal((await q('select count(*)::int n from meetings where id=$1', [MID]))[0].n, 0);
    assert.equal((await q('select count(*)::int n from contact_calls where id=$1', [s.call.id]))[0].n, 1, 'the summary stays in the call log');
    await q('select meeting_restore($1::jsonb)', [del]); await q('select meeting_restore($1::jsonb)', [del]);
    const rs = (await q('select call_id, done_at from meetings where id=$1', [MID]))[0];
    assert.equal(rs.call_id, s.call.id); assert.ok(rs.done_at, 'restored exactly as it was');
    await fails(() => q('update meetings set dur = 30 where id=$1', [MID]).then(async () => { if ((await q('select dur from meetings where id=$1', [MID]))[0].dur === 30) throw new Error('written'); throw new Error('denied'); }), /denied/);
  });
  for (const role of ['anon', 'authenticated']) await as(role, role === 'anon' ? null : OTHER, async () => {
    assert.equal((await q('select * from meetings').catch(() => [])).length, 0);
    await fails(() => q('select meeting_save($1::jsonb)', [{ contact_id: mc, date: day(1), time: '10:00' }]));
    await fails(() => q('select meeting_delete($1)', [MID]));
    await fails(() => q('select bulk_done($1::jsonb)', [{ rows: [], meetings: [] }]));
  });
  ok('022: runs twice; a client with name + phone only; meeting saved and edited by its id; date / time / length / person checked; done with or without a summary (closes the open follow-up, undo reopens it); summary follow-up kept; several at once all or nothing with one undo; cancel + undo exactly once; no direct writes; closed to anon and non-members');
}

// ── 023 – 027 (today's live schema), then 028: a property for sale AND rent; one lead order on several properties ──
{
  for (const f of ['023_broadcast_import', '024_google_calendar', '025_google_calendar_fix', '026_import_optional', '027_round_dec7']) {
    const s = readFileSync(new URL(`../supabase/${f}.sql`, import.meta.url), 'utf8'); await db.exec(s); await db.exec(s);
  }
  const sql28 = readFileSync(new URL('../supabase/028_sale_rent_multi.sql', import.meta.url), 'utf8');
  const before28 = (await cnt())[0];
  await db.exec(sql28); await db.exec(sql28);
  assert.deepEqual((await cnt())[0], before28);
  const B = '88888888-8888-4888-8888-888888888801', R = '88888888-8888-4888-8888-888888888802', S2 = '88888888-8888-4888-8888-888888888803';
  const L = '88888888-8888-4888-8888-888888888810';
  const own = (id, phone, x) => ({ id, v: 2, contact: { phone, name: 'בעלים ' + phone.slice(-3), entity_type: 'private' }, built_sqm: 80, ...x });
  const row = async (id) => (await q('select deal_kind, asking_price::float8 sp, asking_rent::float8 rp, is_rented, ai_price_per_sqm::float8 ai from owner_deals where id=$1', [id]))[0];
  let multi, single, ownerReq;
  await as('authenticated', LEAH, async () => {
    // the property: sale + rent, two prices
    await q('select save_owner_deal($1::jsonb)', [own(B, '0548888001', { address: 'שדרות הניסוי 15, קריית גת', deal_kind: 'both', asking_price: 2100000, asking_rent: 9500, is_rented: true, monthly_rent: 8000, ai_price_per_sqm: 9000 })]);
    assert.deepEqual(await row(B), { deal_kind: 'both', sp: 2100000, rp: 9500, is_rented: true, ai: 9000 });
    // an app from before 028 (cannot show "both"): no kind, no asking_rent → both, the rent and the tenant kept
    await q('select save_owner_deal($1::jsonb)', [{ ...own(B, '0548888001', { address: 'שדרות הניסוי 15, קריית גת', asking_price: 2000000 }), v: undefined }]);
    assert.deepEqual(await row(B), { deal_kind: 'both', sp: 2000000, rp: 9500, is_rented: true, ai: null });
    // sale only → the rent price is dropped
    await q('select save_owner_deal($1::jsonb)', [own(B, '0548888001', { address: 'שדרות הניסוי 15, קריית גת', deal_kind: 'sale', asking_price: 2100000, asking_rent: 9500 })]);
    assert.equal((await row(B)).rp, null);
    await q('select save_owner_deal($1::jsonb)', [own(B, '0548888001', { address: 'שדרות הניסוי 15, קריית גת', deal_kind: 'both', asking_price: 2100000, asking_rent: 9500 })]);
    await q('select save_owner_deal($1::jsonb)', [own(R, '0548888002', { address: 'רחוב המבחן 3, אשקלון', deal_kind: 'rent', asking_price: 14000 })]);
    await q('select save_owner_deal($1::jsonb)', [own(S2, '0548888003', { address: 'דרך הבדיקה 40, נתיבות', deal_kind: 'sale', asking_price: 3400000 })]);
    await q('select save_lead_deal($1::jsonb)', [{ id: L, contact: { phone: '0548888010', name: 'רונית בדיקה', entity_type: 'private' } }]);
  });
  await fails(() => q(`update owner_deals set asking_rent = 5000 where id = $1`, [R]), /check/);   // a rent price only on a "both" property
  await fails(() => q(`update owner_deals set ai_price_per_sqm = 1 where id = $1`, [R]), /check/);
  await fails(() => q(`update owner_deals set deal_kind = 'swap' where id = $1`, [R]), /check/);

  await as('authenticated', LEAH, async () => {
    const mk = (p) => q('select signing_create($1::jsonb) r', [p]).then(r => r[0].r);
    // owner agreement on a "both" property: two fees, both prices
    const o = { owner_deal_id: B, kind: 'owner_order', excl_months: 0, price: 2100000 };
    await fails(() => mk({ ...o, fee_value: 2 }), /למכירה ולהשכרה/);
    await fails(() => mk({ ...o, fee_sale: 2, fee_rent: 13 }), /עד 12/);
    await fails(() => mk({ ...o, fee_sale: 'x', fee_rent: 1 }), /מספר בלבד/);
    ownerReq = await mk({ ...o, fee_sale: 2.5, fee_rent: 1, rent_price: 9000 });
    const orq = (await q('select fee_value::float8 fv, fee_sale::float8 fs, fee_rent::float8 fr, teaser_snapshot t from signing_requests where id=$1', [ownerReq.id]))[0];
    assert.deepEqual([orq.fv, orq.fs, orq.fr, orq.t.deal_kind, orq.t.sale_price, orq.t.monthly_rent], [2.5, 2.5, 1, 'both', 2100000, 9000]);
    // a property of one kind: as before (fee_value)
    const r1 = await mk({ owner_deal_id: R, kind: 'owner_order', excl_months: 0, fee_value: 2, price: 14000 });
    assert.equal((await q('select fee_sale from signing_requests where id=$1', [r1.id]))[0].fee_sale, null);
    // a lead's order on three properties: one document, the properties in the order picked
    const m = { kind: 'client_order', lead_id: L, owner_deal_ids: [R, B, S2] };
    await fails(() => mk({ ...m, fee_sale: 2 }), /להשכרה/);
    await fails(() => mk({ ...m, fee_rent: 1 }), /למכירה/);
    await fails(() => mk({ ...m, owner_deal_ids: [R, R], fee_sale: 2, fee_rent: 1 }), /פעמיים/);
    await fails(() => mk({ ...m, lead_id: null, fee_sale: 2, fee_rent: 1 }), /המתעניין/);
    await fails(() => mk({ ...m, owner_deal_ids: [], fee_sale: 2, fee_rent: 1 }), /לפחות נכס/);
    multi = await mk({ ...m, fee_sale: 1.5, fee_rent: 2 });
    const mr = (await q('select owner_deal_id, lead_deal_id, items, fee_sale::float8 fs, fee_rent::float8 fr, teaser_snapshot t from signing_requests where id=$1', [multi.id]))[0];
    assert.deepEqual([mr.owner_deal_id, mr.lead_deal_id, mr.fs, mr.fr], [R, L, 1.5, 2]);
    assert.deepEqual(mr.items.map(x => [x.owner_deal_id, x.teaser.deal_kind, x.teaser.sale_price, x.teaser.monthly_rent]),
      [[R, 'rent', null, 14000], [B, 'both', 2100000, 9500], [S2, 'sale', 3400000, null]]);
    assert.equal(mr.items[1].address, 'שדרות הניסוי 15, קריית גת');
    const ns = (await q(`select link, body from notifications where signing_request_id=$1 and type='signing_sent'`, [multi.id]))[0];
    assert.equal(ns.link, `#/m/lead/${L}`); assert.match(ns.body, /3 נכסים/);
    // one property from the lead's card: no list, its own kind's fee only
    single = await mk({ kind: 'client_order', lead_id: L, owner_deal_ids: [S2], fee_sale: 3, fee_rent: 1 });
    assert.deepEqual(Object.values((await q('select items, fee_sale::float8 fs, fee_rent::float8 fr from signing_requests where id=$1', [single.id]))[0]), [null, 3, null]);
    // a closed property cannot be in a list
    await db.exec('reset role;'); await q(`update owner_deals set status = 'closed', closed_at = now() where id = $1`, [S2]);
    await db.exec(`select set_config('request.jwt.claim.sub', '${LEAH}', false); set role authenticated;`);
    await fails(() => mk({ ...m, fee_sale: 2, fee_rent: 1 }), /לא פעיל/);
    await fails(() => mk({ ...m, owner_deal_ids: [S2], fee_sale: 2 }), /לא פעיל/);   // one ticked property too
    await fails(() => q('select signing_create_020($1::jsonb)', [m]), /denied/);
    // the purpose the lead sees never holds a part of the address
    await db.exec('reset role;');
    const op = (await q(`select id, value from option_lists where list_key = 'owner_purpose' and value ~ '^[א-ת]{3,}' limit 1`))[0];
    assert.ok(op, 'an owner purpose in the seed');
    const was = (await q(`select purpose_id, address from owner_deals where id = $1`, [R]))[0];
    await q(`update owner_deals set purpose_id = $2, address = $3 where id = $1`, [R, op.id, `רחוב ${op.value.split(/[\s,/]+/)[0]} 4, אשדוד`]);
    await db.exec(`select set_config('request.jwt.claim.sub', '${LEAH}', false); set role authenticated;`);
    await fails(() => mk({ ...m, owner_deal_ids: [R, B], fee_sale: 2, fee_rent: 1 }), /ייעוד הנכס מכיל את הכתובת/);
    await db.exec('reset role;'); await q(`update owner_deals set purpose_id = $2, address = $3 where id = $1`, [R, was.purpose_id, was.address]);
    await db.exec(`select set_config('request.jwt.claim.sub', '${LEAH}', false); set role authenticated;`);
  });
  await q(`update owner_deals set status = 'active', closed_at = null where id = $1`, [S2]);
  await as('authenticated', OTHER, () => fails(() => q('select signing_create($1::jsonb)', [{ kind: 'client_order', lead_id: L, owner_deal_ids: [R], fee_rent: 1 }])));
  await fails(() => q(`update signing_requests set items = '[]'::jsonb where id = $1`, [multi.id]), /check/);
  await fails(() => q(`update signing_requests set fee_rent = 13 where id = $1`, [multi.id]), /check/);

  // the wording (service side)
  const bodyOf = async (id) => (await q('select signing_body(r, t) b from signing_requests r join agreement_templates t on t.id = r.template_id where r.id = $1', [id]))[0].b;
  const tv = (await q(`select version, is_active from agreement_templates where kind = 'client_order' order by version`));
  assert.deepEqual(tv, [{ version: 1, is_active: false }, { version: 2, is_active: true }]);
  const mb = await bodyOf(multi.id), sb = await bodyOf(single.id), ob = await bodyOf(ownerReq.id);
  assert.ok(mb.includes('של כל אחד מהנכסים שפרטיהם מפורטים לעיל (כל אחד מהם יקרא להלן: "הנכס")'), 'several: each one is "הנכס"');
  assert.ok(mb.includes('בקניה: סך של 1.5% מהמחיר הכולל של הנכס. בהשכרה: סך של 2 חודשי שכירות. לכל תשלום'), mb);
  assert.ok(sb.includes('של הנכס שפרטיו מפורטים לעיל (להלן: "הנכס")') && sb.includes('בקניה: סך של 3% מהמחיר הכולל של הנכס. לכל תשלום') && !sb.includes('בהשכרה'), sb);
  assert.ok(!/\{\{|\}\}/.test(mb + sb + ob), 'no placeholder left');
  assert.ok(ob.includes('למכירת או להשכרת') || ob.includes('מכירה או השכרה'), 'the owner wording: sale or rent');
  assert.ok(ob.includes('במכירה: סך של 2.5% מהמחיר הכולל של הנכס\nבהשכרה: סך של חודש שכירות אחד'), ob);
  // an order made before 028 (template v1) keeps its wording
  const v1 = (await q(`select r.id from signing_requests r join agreement_templates t on t.id = r.template_id where t.kind = 'client_order' and t.version = 1 limit 1`))[0];
  if (v1) assert.ok((await bodyOf(v1.id)).includes('בקניה: סך של 2% [מהמחיר הכולל של הנכס]'), 'old orders unchanged');

  // the public side: the list without addresses before the signature, with them after
  const tok = (await q('select token from signing_requests where id=$1', [multi.id]))[0].token;
  await as('service_role', null, async () => {
    const g = (await q('select signing_public_get($1) r', [tok]))[0].r;
    assert.equal(g.state, 'open'); assert.equal(g.items.length, 3);
    const flat = JSON.stringify(g);
    for (const w of ['הניסוי', 'המבחן', 'הבדיקה', 'קריית גת', 'אשקלון', 'נתיבות']) assert.ok(!flat.includes(w), 'pre-sign payload leaks ' + w);
    assert.equal((await q('select signing_public_begin($1) r', [tok]))[0].r.state, 'ok');
    const done = { id: multi.id, signed_at: new Date().toISOString(), full_name: 'רונית בדיקה', id_number: '000000018', home_address: 'הרצל 1, חיפה',
      signature_png_path: 'x/sig.png', pdf_path: 'x/m.pdf', pdf_sha256: 'cd'.repeat(32), ip: '203.0.113.9', user_agent: 'UA' };
    const c = (await q('select signing_public_complete($1::jsonb) r', [done]))[0].r;
    assert.equal(c.state, 'signed'); assert.deepEqual(c.items.map(x => x.address), ['רחוב המבחן 3, אשקלון', 'שדרות הניסוי 15, קריית גת', 'דרך הבדיקה 40, נתיבות']);
    const g2 = (await q('select signing_public_get($1) r', [tok]))[0].r;
    assert.equal(g2.state, 'signed'); assert.equal(g2.items[2].address, 'דרך הבדיקה 40, נתיבות');
    const n = (await q(`select link, body from notifications where signing_request_id=$1 and type='signing_signed'`, [multi.id]))[0];
    assert.equal(n.link, `#/m/lead/${L}`); assert.match(n.body, /3 נכסים/);
    const info = (await q('select signing_public_notify_info($1) r', [multi.id]).catch(() => [{ r: null }]))[0].r;
    if (info) assert.equal(info.request.items.length, 3, 'the e-mail gets the list');
  });
  for (const role of ['anon', 'authenticated']) await as(role, role === 'anon' ? null : LEAH, async () => {
    await fails(() => q('select signing_public_get($1)', [tok]), /denied/);
    await fails(() => q('select signing_item(d) from owner_deals d limit 1'), /denied/);
  });

  // sharing a "both" property: its rent too
  await as('authenticated', LEAH, async () => {
    const sh = (await q('select share_create($1::jsonb) r', [{ owner_deal_id: B, lead_id: L, photos: [] }]))[0].r;
    const snap = (await q('select snapshot from property_shares where id=$1', [sh.id]))[0].snapshot;
    assert.deepEqual([snap.deal_kind, Number(snap.price), Number(snap.rent_price)], ['both', 2100000, 9500]);
  });
  // 029: the file's notes go into the client's notes
  const sql29 = readFileSync(new URL('../supabase/029_import_notes.sql', import.meta.url), 'utf8');
  await db.exec(sql29); await db.exec(sql29);
  await as('authenticated', LEAH, async () => {
    const id = '29292929-2929-4929-8929-292929292929';
    const r = (await q('select contacts_import($1::jsonb) r', [{ id, type: 'lead', rows: [
      { name: 'הערות ליד', phone: '052-9290001', cat: 'לוגיסטיקה', notes: 'מחסן 5,000 מ״ר\nפרטים לאימות: שם החברה' },
      { name: 'הערות בעלים', phone: '052-9290002', cat: 'לוגיסטיקה', notes: '  ', type: 'owner' },
      { name: 'בלי הערות', phone: '052-9290003', cat: 'לוגיסטיקה' }] }]))[0].r;
    assert.equal(r.added, 3);
    const n = await q(`select c.name, coalesce(l.notes, o.notes) notes from contacts c left join lead_deals l on l.contact_id = c.id
      left join owner_deals o on o.contact_id = c.id where c.import_id = $1 order by c.phone`, [id]);
    assert.deepEqual(n.map(x => x.notes), ['מחסן 5,000 מ״ר\nפרטים לאימות: שם החברה', null, null]);
  });
  await as('anon', null, () => fails(() => q('select contacts_import($1::jsonb)', [{ id: '29292929-2929-4929-8929-292929292920', type: 'lead', rows: [] }])));
  ok('029: runs twice; a file\'s notes land in the client\'s notes (lead or owner), empty notes stay empty; closed to anon');
  ok('028: runs twice; a property for sale AND rent keeps two prices (an older app keeps them; sale only drops the rent); checks on kind / rent price / AI price; owner agreement on it needs two fees and reads "מכירה או השכרה" with two fee lines; a lead order on 1–20 active properties: one document, items in the order picked, fees per kind present, checked; wording v2 for one / several, old orders unchanged; the list has no address before signing, every address after; notifications point to the lead; share carries the rent; closed to anon and to non-members');
}

console.log(`\nDB tests passed: ${pass}`);
