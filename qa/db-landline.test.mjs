// 031 on an in-memory Postgres: schema + every migration (030 and later twice). Usage: node db-landline.test.mjs
import { createRequire } from 'node:module'; import { pathToFileURL, fileURLToPath } from 'node:url'; import { readFileSync, readdirSync } from 'node:fs'; import assert from 'node:assert/strict';
const R = process.argv[2] || fileURLToPath(new URL('..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, ''), req = createRequire(R + '/qa/package.json');
const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite'))); const { pgcrypto } = await import(pathToFileURL(req.resolve('@electric-sql/pglite/contrib/pgcrypto')));
const rd = (f) => readFileSync(`${R}/supabase/${f}`, 'utf8').replace(/\r\n/g, '\n').replaceAll('LEAH_EMAIL@example.com', 'leah@example.com');
const L = '11111111-1111-4111-8111-111111111111', O = '22222222-2222-4222-8222-222222222222';
const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`create schema auth; create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema extensions;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role; alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb); alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated; grant all on storage.objects to anon, authenticated;
  insert into auth.users values ('${L}', 'leah@example.com');`);
await db.exec(rd('schema.sql'));
for (const f of readdirSync(R + '/supabase').filter(x => /^0\d\d_.*\.sql$/.test(x)).sort()) { try { await db.exec(rd(f)); if (f >= '030') await db.exec(rd(f)); } catch (e) { console.error(f, e.message); process.exit(1); } }
await db.exec(`insert into auth.users values ('${O}', 'o@example.com')`);
const q = (s, p) => db.query(s, p).then(r => r.rows), one = async (s, p) => (await q(s, p))[0];
const as = async (role, uid, fn) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid}', false); set role ${role};`); try { return await fn(); } finally { await db.exec('reset role'); } };
const rpc = (n, ...a) => as('authenticated', L, async () => (await one(`select public.${n}(${a.map((_, i) => '$' + (i + 1)).join(',')}) r`, a)).r);
const bad = async (fn, re) => { try { await fn(); } catch (e) { assert.match(e.message, re); return; } assert.fail('should fail: ' + re); };
const id = () => crypto.randomUUID(); let ph = 0, n = 0; const ok = (s) => console.log('  ✓', s, ++n);
const C = async (x = {}) => (await one(`insert into contacts (phone, name, entity_type, email) values ($1, $2, 'private', $3) returning id`, ['050-' + String(++ph).padStart(7, '0'), x.name || 'לקוח', x.email || null])).id;
// 031: a client with only a landline, saved through the app's own save functions
const saveLead = (contact, deal = id()) => rpc('save_lead_deal', { v: 2, id: deal, contact: { v: 2, name: 'מוקד', entity_type: 'company', company_name: 'חברה', ...contact }, need_ids: [], purpose_ids: [], category_ids: [] });
const con = (i) => one('select * from contacts where id = $1', [i]), cnt = async () => +(await one('select count(*) n from contacts')).n;
{ const i = id(), dl = id(), r = await saveLead({ id: i, no_mobile: true, phone: null, phone2: '035551234', email: 'A@b.co' }, dl);
  assert.equal(r.contact_id, i); let x = await con(i); assert.deepEqual([x.phone, x.phone2, x.company_name, x.email], [null, '03-5551234', 'חברה', 'a@b.co']);
  const k = await cnt(); await saveLead({ id: i, no_mobile: true, phone: null, phone2: '035551234' }, dl); assert.equal(await cnt(), k, 'a retry adds nothing');
  await saveLead({ id: i, phone: '0521234567', phone2: '035551234' }, dl); x = await con(i); assert.equal(x.phone, '052-1234567'); assert.equal(await cnt(), k);
  await bad(() => saveLead({ id: i, no_mobile: true, phone: null, phone2: '035551234' }, dl), /בינתיים/); assert.equal((await con(i)).phone, '052-1234567', 'an old form does not erase it');
  await saveLead({ id: i, no_mobile: true, remove_mobile: true, phone: null, phone2: '035551234' }, dl); assert.equal((await con(i)).phone, null); assert.equal(await cnt(), k);
  ok('a landline-only client: added once, gets a mobile later, the mobile can be taken off; always the same client'); }
{ const j = await C(); const before = await con(j);
  for (const x of [{}, { id: id() }, { id: id(), no_mobile: true }, { id: id(), no_mobile: true, phone2: '123' }, { id: j }]) await bad(() => saveLead({ phone: null, ...x }), /10 ספרות|לא נראה תקין/);
  assert.equal((await con(j)).phone, before.phone); ok('no mobile and no valid extra phone is still refused; a stored mobile is never dropped by an older app'); }
{ const r = await rpc('save_owner_deal', { v: 2, id: id(), contact: { v: 2, id: id(), no_mobile: true, phone: null, phone2: '03-5551234', name: 'אחר', entity_type: 'private' }, purpose_ids: [], category_ids: [] }); assert.equal((await con(r.contact_id)).name, 'אחר');
  await as('authenticated', O, () => bad(() => q('select save_lead_deal($1)', [{ contact: { id: id(), no_mobile: true, phone2: '035551234', name: 'x' } }]), /אין הרשאה/)); ok('owners too, a second client on the same line; only for members'); }
console.log(`SQL 031 passed ${n}`);