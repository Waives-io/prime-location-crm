// 032: Make's request → the Edge Function's handler → the real SQL, on an in-memory Postgres (invented data). Usage: node db-lead-intake.test.mjs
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
const { handle, toLead, cleanPhone } = await import('../supabase/functions/lead-intake/handler.js');
const SECRET = 'qa-only-'.repeat(6), logs = [];
const call = (p) => as('service_role', '', async () => (await one('select public.campaign_lead_intake($1) r', [p])).r);
const deps = { secret: SECRET, log: (m) => logs.push(m), rpc: (name, { p }) => { assert.equal(name, 'campaign_lead_intake'); return call(p); } };
const send = async (body, { secret = SECRET, type = 'application/x-www-form-urlencoded', method = 'POST', d = deps } = {}) => {
  const r = await handle(new Request('https://x.test/', { method, headers: { 'content-type': type, ...(secret == null ? {} : { 'x-intake-secret': secret }) },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : type.includes('json') ? JSON.stringify(body) : new URLSearchParams(body).toString() } : {}) }), d);
  return { s: r.status, b: await r.json() }; };
let lid = 700000; const fd = (o) => JSON.stringify(Object.entries(o).map(([name, v]) => ({ name, values: [v] })));
const mk = (o, x = {}) => ({ lead_id: String(++lid), campaign_name: 'מחסנים בדרום', form_name: 'טופס דוגמה', created_time: new Date().toISOString(), field_data: fd(o), ...x });
const row = (i) => one('select * from campaign_leads where meta_lead_id = $1', [i]), dealOf = (r) => one('select * from lead_deals where id = $1', [r.lead_deal_id]), contactOf = (r) => one('select * from contacts where id = $1', [r.contact_id]);
const count = async (t) => +(await one(`select count(*) n from ${t}`)).n;

{ const n = await count('campaign_leads'), b = mk({ full_name: 'x' });
  assert.equal((await send(b, { secret: null })).s, 401); assert.equal((await send(b, { secret: SECRET + 'x' })).s, 401); assert.equal((await send(b, { method: 'GET' })).s, 405);
  assert.equal((await send(b, { d: { ...deps, secret: '' }, secret: '' })).s, 503, 'no secret set: closed, not open');
  assert.equal((await send({ ...b, lead_id: '' })).s, 400); assert.equal((await send('{bad', { type: 'application/json' })).s, 400); assert.equal((await send('a=' + 'x'.repeat(70000))).s, 413);
  assert.equal(await count('campaign_leads'), n);
  for (const [role, u] of [['anon', ''], ['authenticated', L], ['authenticated', O]]) await as(role, u, () => bad(() => q('select campaign_lead_intake($1)', [{ lead_id: '1' }]), /permission denied/));
  ok('wrong / no secret, no secret configured, bad body, too big: refused; the SQL function is closed to the app and to the public key'); }
{ const b = mk({ full_name: 'נועם בדיקה', phone_number: '+972501230001', email: 'Noam@Example.com', 'מה_התקציב_שלך?': 'עד 10,000 "₪"', city: 'אשקלון' }), r = await send(b);
  assert.deepEqual(r, { s: 200, b: { ok: true, status: 'created', review: null } });
  const x = await row(b.lead_id), c = await contactOf(x), d = await dealOf(x);
  assert.deepEqual([c.name, c.phone, c.email], ['נועם בדיקה', '050-1230001', 'noam@example.com']); assert.equal((await one('select value from option_lists where id = $1', [c.lead_source_id])).value, 'פייסבוק');
  assert.equal(d.is_draft, true); assert.equal(d.status, 'active'); assert.equal(d.notes, 'מה התקציב שלך? עד 10,000 "₪"\nעיר: אשקלון');
  assert.deepEqual([x.campaign, x.form_name, x.answers.length, x.review], ['מחסנים בדרום', 'טופס דוגמה', 5, null]);
  const note = await one("select * from notifications where type = 'campaign_lead'"); assert.equal(note.link, '#/m/lead/' + d.id); assert.match(note.title, /נועם בדיקה/);
  const before = [await count('contacts'), await count('lead_deals'), await count('notifications')];
  assert.equal((await send(b)).b.status, 'exists'); assert.equal((await send({ ...b, field_data: fd({ full_name: 'אחר', phone_number: '0501239999' }) })).b.status, 'exists');
  assert.deepEqual([await count('contacts'), await count('lead_deals'), await count('notifications')], before); ok('a full lead: draft, source, notes, all answers, bell; a retry adds and changes nothing');
  // the same person again, other details: attached, nothing overwritten
  const b2 = mk({ full_name: 'נועם אחר', phone_number: '050-123 0001', email: 'other@example.com', company_name: 'חברה חדשה' }); assert.equal((await send(b2)).b.status, 'attached');
  const y = await row(b2.lead_id), c2 = await contactOf(y); assert.equal(y.contact_id, x.contact_id); assert.deepEqual({ ...c2, updated_at: 0 }, { ...c, updated_at: 0 });
  assert.equal((await dealOf(y)).notes, 'שם בטופס: נועם אחר\nחברה בטופס: חברה חדשה\nמייל בטופס: other@example.com'); ok('a known mobile: a second draft on the same client, its details untouched, the differences in the notes');
  // Leah deletes the drafts: the details go, the id stays, a retry does not bring it back
  await rpc('drafts_delete', { lead: [x.lead_deal_id, y.lead_deal_id] }); const z = await row(b.lead_id);
  assert.deepEqual([z.lead_deal_id, z.contact_id, z.name, z.phone_raw, z.email, z.answers.length], [null, null, null, null, null, 0]); assert.equal(await count("contacts where phone = '050-1230001'"), 0);
  assert.equal(await count("notifications where type = 'campaign_lead'"), 0); assert.equal((await send(b)).b.status, 'exists'); assert.equal(await count("contacts where phone = '050-1230001'"), 0); ok('a deleted lead leaves only its Meta id and does not come back'); }
{ for (const [o, review, phone, phone2, notes] of [
    [{ full_name: 'בלי טלפון' }, 'missing', null, null, null], [{ full_name: 'טעות', phone_number: '05212' }, 'invalid', null, null, 'טלפון שהוקלד: 05212'],
    [{ full_name: 'חברה', phone_number: '035551234' }, 'landline', null, '03-5551234', null], [{ full_name: 'חו״ל', phone_number: '+51512345678' }, 'invalid', null, null, 'טלפון שהוקלד: +51512345678'],
    [{ phone_number: '<test lead: dummy data for phone_number>', email: 'לא מייל' }, 'invalid', null, null, 'מייל בטופס: לא מייל\nטלפון שהוקלד: <test lead: dummy data for phone_number>']]) {
    const b = mk(o), r = await send(b); assert.equal(r.b.review, review, JSON.stringify(o)); const x = await row(b.lead_id), c = await contactOf(x);
    assert.deepEqual([x.review, c.phone, c.phone2, (await dealOf(x)).notes, c.name], [review, phone, phone2, notes, o.full_name || 'ללא שם']); }
  ok('a missing, wrong, foreign or landline number: the lead is kept and flagged, the typed text is in the notes'); }
{ const mkc = async (phone2, name) => (await one("insert into contacts (phone, phone2, name, entity_type) values (null, $1, $2, 'private') returning id", [phone2, name])).id;
  const p1 = await mkc('052-1230071', 'נייד שני'), p2 = await mkc('03-1230072', 'קווי'); await mkc('03-1230073', 'מרכזיה א'); await mkc('03-1230073', 'מרכזיה ב'); const n = await count('contacts');
  for (const [num, id] of [['0521230071', p1], ['031230072', p2]]) { const b = mk({ full_name: 'שם אחר', phone_number: num }); assert.equal((await send(b)).b.status, 'attached'); assert.equal((await row(b.lead_id)).contact_id, id); }
  assert.equal(await count('contacts'), n); assert.equal((await one('select name from contacts where id = $1', [p2])).name, 'קווי');
  assert.equal((await send(mk({ full_name: 'ג', phone_number: '031230073' }))).b.status, 'created'); ok("a number known as one client's extra phone: attached; a line shared by several clients: a new client"); }
{ // Make may send the answers as an object, as JSON, or as separate fields
  const a = await send({ id: 'l:' + ++lid, campaign_name: 'א', field_data: { first_name: 'דנה', last_name: 'דוגמה', phone_number: ['0501230002'], 'שטח_רצוי': '200' } }, { type: 'application/json' }); assert.equal(a.b.status, 'created');
  let x = await row(String(lid)), c = await contactOf(x); assert.deepEqual([c.name, c.phone, (await dealOf(x)).notes], ['דנה דוגמה', '050-1230002', 'שטח רצוי: 200']);
  await send({ lead_id: String(++lid), 'שם מלא': 'רון', 'מספר טלפון': '0501230003', 'שאלה': 'תשובה', ad_name: 'מודעה' }); x = await row(String(lid)); c = await contactOf(x); assert.deepEqual([c.name, c.phone, (await dealOf(x)).notes], ['רון', '050-1230003', 'שאלה: תשובה']);
  await send({ lead_id: String(++lid), field_data: 'לא json' }); assert.equal((await dealOf(await row(String(lid)))).notes, 'תשובות הטופס: לא json');
  for (const [i, o] of Object.entries({ '+972 050-123-0004': '0501230004', 'p:+972501230004': '0501230004', '501230004': '0501230004', '00972501230004': '0501230004', '+15551234567': '', 'דני 050': '' })) assert.equal(cleanPhone(i), o, i);
  assert.equal(toLead({ lead_id: 1, field_data: [{ name: 'full_name', values: ['א'] }, { name: 'full_name', values: ['ב'] }] }).extra[0].a, 'ב'); ok('every shape Make can send; what cannot be read is kept in the notes'); }
{ const b = mk({ full_name: 'סוד פרטי', phone_number: '0501230009' }), n = await count('campaign_leads');
  const r = await send(b, { d: { ...deps, rpc: async () => { throw Object.assign(new Error('Key (phone)=(050-1230009) סוד פרטי'), { code: '23505' }); } } }); assert.equal(r.s, 500); assert.equal(await count('campaign_leads'), n);
  assert.equal((await send(b)).b.status, 'created', 'the next try saves it'); assert.doesNotMatch(logs.join('\n') + JSON.stringify(r), /סוד|0501230009|050-1230009/); assert.match(logs.join(), /23505/); ok('a database error: Make gets 500 and can retry; no personal details in the log or the answer'); }
{ assert.ok((await as('authenticated', L, () => q('select 1 from campaign_leads'))).length > 3); assert.equal((await as('authenticated', O, () => q('select 1 from campaign_leads'))).length, 0);
  await as('anon', '', () => bad(() => q('select 1 from campaign_leads'), /permission denied/)); await as('authenticated', L, () => bad(() => q('delete from campaign_leads'), /permission denied/));
  const x = await one('select * from campaign_leads where lead_deal_id is not null limit 1'); await rpc('mark_set', { key: 'newlead:' + x.id, status: 'done', label: 'ליד חדש', contact_id: x.contact_id }); await bad(() => rpc('mark_set', { key: 'other:' + x.id, status: 'done' }), /check constraint/);
  ok('only a member reads the table, nobody edits it; ✓ on the new row is saved'); }
console.log(`Lead intake tests passed ${n}`);
