// The Edge Function "mail" (023) in Node with fake deps: the email itself, unsubscribe (GET page, POST action),
// Gmail connect (to Google and back), and sending a broadcast (login, refresh, batches, Google's limit, bad address).
// Usage: node mail.test.mjs
import assert from 'node:assert/strict';
import { handle, buildMime, fill, firstName, validEmail, b64url, idTokenEmail, BATCH, SYNC_BATCH, meetingEvent, eventRow, gEventId } from '../supabase/functions/mail/handler.js';

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const SELF = 'https://x.supabase.co/functions/v1/mail', APP = 'https://app.test/crm/';
const TOK = '0b6c3f9e-1a2b-4c3d-8e9f-001122334455', BID = '9b6c3f9e-1a2b-4c3d-8e9f-001122334455';
const jwt = (o) => 'h.' + Buffer.from(JSON.stringify(o)).toString('base64url') + '.s';
const dec = (raw) => Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const subj = (mime) => [...mime.match(/Subject: ((?:=\?UTF-8\?B\?[^?]*\?=(?:\r\n )?)+)/)[1].matchAll(/=\?UTF-8\?B\?([^?]*)\?=/g)].map(m => Buffer.from(m[1], 'base64')).reduce((a, b) => Buffer.concat([a, b]), Buffer.alloc(0)).toString('utf8');
const parts = (mime) => [...mime.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--/g)].map(m => Buffer.from(m[1].replace(/\r\n/g, ''), 'base64').toString('utf8'));

function deps(over = {}) {
  const st = { sends: [], finished: [], states: new Set(['a'.repeat(64)]), account: { email: 'leah@example.com', refresh_token: 'r1' }, optOut: [], saved: null, dropped: false,
    rows: [], gmail: () => ({ ok: true, status: 200, body: { id: 'm' } }), token: () => ({ ok: true, status: 200, body: { access_token: 'acc' } }) };
  const d = {
    st, selfUrl: SELF, appUrl: APP, clientId: 'cid', clientSecret: 'sec', log: () => {},
    async fetchJson(url, body, auth) {
      if (url.includes('oauth2.googleapis.com/token')) return st.token(Object.fromEntries(body));
      st.sends.push({ auth, raw: JSON.parse(body).raw }); return st.gmail(st.sends.length);
    },
    isMember: async (h) => h === 'Bearer good',
    takeState: async (s) => st.states.delete(s),
    saveAccount: async (email, rt, scopes) => { st.saved = { email, rt, scopes }; },
    getAccount: async () => st.account,
    dropAccount: async () => { st.dropped = true; st.account = null; },
    getBroadcast: async (id) => id === BID ? { id, channel: 'mail', subject: '{שם}, נכסים', body: 'שלום {שם}\nליאה' } : null,
    claim: async (_, n) => { const b = st.rows.filter(r => r.status === 'pending').slice(0, n); b.forEach(r => r.status = 'sending'); return b; },
    finish: async (_, cid, status, error) => { st.finished.push({ cid, status, error }); Object.assign(st.rows.find(r => r.contact_id === cid), { status, error }); },
    counts: async () => { const c = { sent: 0, failed: 0, skipped: 0, pending: 0, sending: 0 }; st.rows.forEach(r => c[r.status]++); return c; },
    optOut: async (t) => { st.optOut.push(t); },
    gReset: async () => { st.reset = (st.reset || 0) + 1; },
    ...over,
  };
  return d;
}
const req = (path, init = {}) => new Request(SELF + path, init);
const send = (d, auth = 'Bearer good', body = { broadcast_id: BID }) => handle(req('', { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) }), d);
const people = (n) => Array.from({ length: n }, (_, i) => ({ contact_id: `c${i}`, name: `דנה${i} כהן`, email: `p${i}@example.com`, mail_token: TOK, status: 'pending' }));

// ── helpers ──
assert.equal(firstName('  יוסי   אברהם '), 'יוסי'); assert.equal(firstName(null), '');
assert.equal(fill('היי {שם}, {שם}!', { name: 'מירב כהן' }), 'היי מירב, מירב!');
assert.ok(validEmail('a.b@x.co.il')); assert.ok(!validEmail('a@b')); assert.ok(!validEmail('a b@x.com')); assert.ok(!validEmail('x@y.com\r\nBcc: z@z.com'));
assert.equal(idTokenEmail(jwt({ email: 'Leah@Gmail.com', email_verified: true })), 'leah@gmail.com');
assert.equal(idTokenEmail(jwt({ email: 'x@y.com', email_verified: false })), ''); assert.equal(idTokenEmail('junk'), '');
ok('firstName, fill, validEmail (no header injection), idTokenEmail');

// ── the email ──
const mime = buildMime({ to: 'p@example.com', subject: 'מירב, נכסים <חדשים>', text: 'שלום מירב\n<b>ליאה</b>', unsubUrl: `${SELF}?u=${TOK}` });
assert.match(mime, /^To: p@example\.com\r\nSubject: =\?UTF-8\?B\?/);
assert.equal(subj(mime), 'מירב, נכסים <חדשים>');
const long = 'ש'.repeat(150) + ' 🌼 ' + 'א'.repeat(150), lm = buildMime({ to: 'p@example.com', subject: long, text: 'x', unsubUrl: SELF });
assert.equal(subj(lm), long); assert.ok(lm.split('\r\n').every(l => l.length <= 90)); assert.ok([...lm.matchAll(/=\?UTF-8\?B\?[^?]*\?=/g)].every(m => m[0].length <= 75));
assert.match(mime, new RegExp(`List-Unsubscribe: <${SELF.replace(/[.?/]/g, '\\$&')}\\?u=${TOK}>`));
assert.match(mime, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
const [plain, html] = parts(mime);
assert.match(plain, /שלום מירב\n<b>ליאה<\/b>\n\n--\nלהסרה מהרשימה: https/);
assert.match(html, /dir="rtl"/); assert.match(html, /&lt;b&gt;ליאה/); assert.match(html, /להסרה מהרשימה<\/a>/); assert.match(html, /<br>/);
assert.ok(mime.split('\r\n').every(l => l.length <= 998));
assert.equal(dec(b64url('שלום?>')), 'שלום?>'); assert.ok(!/[+/=]/.test(b64url('ÿÿÿ>>>???')));
ok('the email: encoded Hebrew subject, plain + RTL html (escaped), unsubscribe link + one-click headers');

// ── unsubscribe ──
let d = deps(), r = await handle(req(`?u=${TOK}`), d);
assert.equal(r.status, 200); assert.equal(d.st.optOut.length, 0);
const pg = await r.text(); assert.match(pg, /<form method="post"/); assert.match(pg, /הסרה מהרשימה/);
r = await handle(req(`?u=${TOK}`, { method: 'POST' }), d); assert.match(await r.text(), /הוסרת מהרשימה/); assert.deepEqual(d.st.optOut, [TOK]);
r = await handle(req('?u=../x'), d); assert.equal(r.status, 400);
ok('unsubscribe: opening the link only shows a button; POST unsubscribes; a bad token is refused');

// ── connect: to Google ──
r = await handle(req('?start=' + 'a'.repeat(64)), deps());
assert.equal(r.status, 302); const g = new URL(r.headers.get('location'));
assert.equal(g.origin + g.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
assert.equal(g.searchParams.get('redirect_uri'), SELF); assert.equal(g.searchParams.get('access_type'), 'offline'); assert.equal(g.searchParams.get('prompt'), 'consent');
assert.match(g.searchParams.get('scope'), /gmail\.send .*calendar\.events/); assert.ok(!/gmail\.readonly|mail\.google\.com/.test(g.searchParams.get('scope')));
assert.equal((await handle(req('?start=xyz'), deps())).status, 400);
assert.equal((await handle(req('?start=' + 'a'.repeat(64)), deps({ clientId: '' }))).status, 503);
ok('connect: to Google with send + calendar events scopes (no mail reading), offline + consent; bad state 400; no client id 503');

// ── connect: back from Google ──
const back = async (q, over = {}, tok) => { const dd = deps(over); if (tok) dd.st.token = tok; const rr = await handle(req(q), dd); return { loc: rr.headers.get('location'), st: dd.st }; };
const S = 'a'.repeat(64), goodTok = () => ({ ok: true, status: 200, body: { refresh_token: 'rt', scope: 'openid https://www.googleapis.com/auth/gmail.send email', id_token: jwt({ email: 'liah@gmail.com' }) } });
let b = await back(`?code=c&state=${S}`, {}, goodTok);
assert.equal(b.loc, `${APP}?mail=nocal#/settings`); assert.deepEqual(b.st.saved, { email: 'liah@gmail.com', rt: 'rt', scopes: 'https://www.googleapis.com/auth/gmail.send' });
b = await back(`?code=c&state=${S}`, {}, () => ({ ok: true, status: 200, body: { refresh_token: 'rt', scope: 'openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events', id_token: jwt({ email: 'liah@gmail.com' }) } }));
assert.equal(b.loc, `${APP}?mail=ok#/settings`); assert.equal(b.st.saved.scopes, 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events');
assert.equal(b.st.reset, 1, 'calendar connected: all future meetings to Google again');
b = await back(`?code=c&state=${S}`, {}, () => ({ ok: true, status: 200, body: { refresh_token: 'rt', scope: 'openid email https://www.googleapis.com/auth/calendar.events', id_token: jwt({ email: 'liah@gmail.com' }) } }));
assert.equal(b.loc, `${APP}?mail=nomail#/settings`);
assert.equal((await back(`?code=c&state=${'b'.repeat(64)}`, {}, goodTok)).loc, `${APP}?mail=expired#/settings`);
assert.equal((await back(`?error=access_denied&state=${S}`)).loc, `${APP}?mail=cancelled#/settings`);
b = await back(`?code=c&state=${S}`, {}, () => ({ ok: true, status: 200, body: { refresh_token: 'rt', scope: 'openid email', id_token: jwt({ email: 'x@y.com' }) } }));
assert.equal(b.loc, `${APP}?mail=noscope#/settings`); assert.equal(b.st.saved, null);
b = await back(`?code=c&state=${S}`, {}, () => ({ ok: false, status: 400, body: { error: 'invalid_grant' } }));
assert.equal(b.loc, `${APP}?mail=failed#/settings`); assert.equal(b.st.saved, null);
ok('back from Google: mail + calendar → ok, one of them → nocal / nomail (saved with its scopes); expired / cancelled / send unticked / failed save nothing');

// ── send ──
d = deps(); d.st.rows = people(BATCH + 3);
r = await send(d, 'Bearer bad'); assert.equal(r.status, 401); assert.equal(d.st.sends.length, 0);
r = await send(d, 'Bearer good', { broadcast_id: 'x' }); assert.equal(r.status, 400);
r = await send(d, 'Bearer good', { broadcast_id: '1b6c3f9e-1a2b-4c3d-8e9f-001122334455' }); assert.equal(r.status, 404);
ok('send: needs Leah\'s login, a valid id and an existing broadcast');
r = await send(d); let j = await r.json();
assert.equal(d.st.sends.length, BATCH); assert.deepEqual([j.sent, j.pending, j.stopped], [BATCH, 3, null]);
assert.equal(d.st.sends[0].auth, 'Bearer acc');
const m0 = dec(d.st.sends[0].raw); assert.match(m0, /^To: p0@example\.com/);
assert.equal(subj(m0), 'דנה0, נכסים');
assert.match(parts(m0)[0], /^שלום דנה0\nליאה/);
j = await (await send(d)).json(); assert.deepEqual([j.sent, j.pending], [BATCH + 3, 0]);
ok(`send: ${BATCH} per call, each email personal (subject + body), the next call sends the rest`);

d = deps(); d.st.rows = people(4); d.st.rows[1].email = 'bad@@x';
d.st.gmail = (n) => n === 3 ? { ok: false, status: 429, body: { error: { message: 'Daily limit exceeded' } } } : { ok: true, status: 200, body: {} };
j = await (await send(d)).json();
assert.equal(j.stopped, 'limit'); assert.deepEqual([j.sent, j.failed, j.pending, j.sending], [2, 1, 1, 0]);
assert.equal(d.st.rows[1].error, 'כתובת מייל לא תקינה');
ok('Google\'s daily limit: stops, that one and the rest back to waiting (nothing stuck in "sending"); bad address → failed');

d = deps(); d.st.rows = people(3); d.st.gmail = (n) => n === 1 ? { ok: false, status: 400, body: { error: { message: 'Invalid To header' } } } : { ok: true, status: 200, body: {} };
j = await (await send(d)).json(); assert.deepEqual([j.sent, j.failed, j.stopped], [2, 1, null]); assert.equal(d.st.rows[0].error, 'Invalid To header');
d = deps(); d.st.rows = people(2); d.st.gmail = () => ({ ok: false, status: 503, body: {} });
j = await (await send(d)).json(); assert.deepEqual([j.stopped, j.pending], ['google', 2]);
d = deps(); d.st.rows = people(3); d.st.gmail = (n) => n === 1 ? { ok: false, status: 403, body: { error: { message: 'Delegation denied', errors: [{ reason: 'domainPolicy' }] } } } : { ok: true, status: 200, body: {} };
j = await (await send(d)).json(); assert.deepEqual([j.sent, j.failed, j.stopped], [2, 1, null]);
d = deps(); d.st.rows = people(3); d.st.gmail = () => ({ ok: false, status: 403, body: { error: { message: 'Rate', errors: [{ reason: 'userRateLimitExceeded' }] } } });
j = await (await send(d)).json(); assert.deepEqual([j.stopped, j.pending, j.failed], ['limit', 3, 0]);
ok('one rejected address fails alone; Google down → "google", all wait; 403 policy fails one, 403 rate limit waits');

d = deps(); d.st.rows = people(2); d.st.token = () => ({ ok: false, status: 400, body: { error: 'invalid_grant' } });
r = await send(d); assert.equal(r.status, 409); assert.equal((await r.json()).code, 'NO_MAIL'); assert.ok(d.st.dropped); assert.equal(d.st.sends.length, 0);
d = deps(); d.st.account = null; r = await send(d); assert.equal((await r.json()).code, 'NO_MAIL');
d = deps(); d.st.rows = people(1); d.st.token = () => ({ ok: false, status: 500, body: {} }); r = await send(d); assert.equal(r.status, 502); assert.ok(!d.st.dropped);
ok('Gmail access revoked → account dropped + NO_MAIL; not connected → NO_MAIL; Google token error → 502, kept');

// ── Google Calendar (024) ──
const CALS = 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events';
function calDeps(api) {
  const dd = deps(); Object.assign(dd.st, { account: { email: 'l@x.com', refresh_token: 'r1', scopes: CALS }, calls: [], marks: [], delDone: [],
    deletes: [{ event_id: 'old1' }], dirty: [] });
  Object.assign(dd, { today: () => '2026-12-03',
    gapi: async (method, url, body, auth) => { dd.st.calls.push({ method, url, body, auth }); return api(method, url, body); },
    gDeletes: async () => dd.st.deletes, gDeleteDone: async (id) => { dd.st.delDone.push(id); },
    gDirty: async (from, n) => { dd.st.dirtyFrom = from; return dd.st.dirty.slice(0, n); },
    gMark: async (id, ev, rev) => { dd.st.marks.push([id, ev, rev]); } });
  return dd;
}
const ev = meetingEvent({ id: 'm1', date: '2026-12-04', time: '10:30:00', dur: 90, place: 'המשרד', note: 'להביא תשריט', contacts: { name: 'יוסי אברהם', phone: '054-1110001' } });
assert.equal(ev.summary, 'פגישה: יוסי אברהם'); assert.equal(ev.location, 'המשרד');
assert.deepEqual([ev.start, ev.end], [{ dateTime: '2026-12-04T10:30:00', timeZone: 'Asia/Jerusalem' }, { dateTime: '2026-12-04T12:00:00', timeZone: 'Asia/Jerusalem' }]);
assert.match(ev.description, /054-1110001\nלהביא תשריט/); assert.equal(ev.extendedProperties.private.plm, 'm1');
assert.equal(meetingEvent({ id: 'x', date: '2026-12-04', time: '23:30', dur: 60 }).end.dateTime, '2026-12-04T23:59:00');
assert.deepEqual(eventRow({ id: 'e', summary: 'רופא שיניים', start: { dateTime: '2026-12-04T09:00:00+02:00' }, end: { dateTime: '2026-12-04T10:00:00+02:00' } }),
  { id: 'e', title: 'רופא שיניים', s: '2026-12-04T09:00', e: '2026-12-04T10:00', allDay: false });
assert.equal(eventRow({ id: 'e', status: 'cancelled', start: { date: '2026-12-04' } }), null);
assert.equal(eventRow({ id: 'e', extendedProperties: { private: { plm: 'm1' } }, start: { dateTime: '2026-12-04T09:00:00+02:00' }, end: { dateTime: '2026-12-04T10:00:00+02:00' } }), null);
assert.deepEqual(eventRow({ id: 'e', start: { date: '2026-12-04' }, end: { date: '2026-12-05' } }), { id: 'e', title: 'תפוס', s: '2026-12-04', e: '2026-12-05', allDay: true });
ok('calendar: a meeting as a Google event (Israel time, name + phone, ends by midnight, tagged); her events → rows; cancelled / the app\'s own are left out');

d = calDeps((m, url) => ({ ok: true, status: 200, body: { items: [
  { id: 'a', summary: 'יום הולדת לאמא', start: { dateTime: '2026-12-04T19:00:00+02:00' }, end: { dateTime: '2026-12-04T21:00:00+02:00' } },
  { id: 'b', summary: 'פגישה: יוסי', extendedProperties: { private: { plm: 'm1' } }, start: { dateTime: '2026-12-04T10:00:00+02:00' }, end: { dateTime: '2026-12-04T11:00:00+02:00' } }] } }));
j = await (await send(d, 'Bearer good', { action: 'cal_events', from: '2026-12-01', to: '2026-12-31' })).json();
assert.deepEqual(j.events.map(x => x.id), ['a']); assert.equal(j.calendar, true);
const u = new URL(d.st.calls[0].url); assert.equal(u.searchParams.get('timeZone'), 'Asia/Jerusalem'); assert.equal(u.searchParams.get('singleEvents'), 'true');
assert.match(u.pathname, /calendars\/primary\/events$/); assert.equal(d.st.calls[0].auth, 'Bearer acc');
assert.equal((await send(d, 'Bearer good', { action: 'cal_events', from: '2026-12-01', to: '2027-06-01' })).status, 400);
assert.equal((await send(d, 'Bearer bad', { action: 'cal_events', from: '2026-12-01', to: '2026-12-02' })).status, 401);
d = calDeps(() => ({ ok: true, status: 200, body: {} })); d.st.account.scopes = null;   // connected before 024: mail only
assert.deepEqual(await (await send(d, 'Bearer good', { action: 'cal_events', from: '2026-12-01', to: '2026-12-02' })).json(), { calendar: false });
assert.equal(d.st.calls.length, 0);
ok('cal_events: her primary calendar in Israel time, only her own events; a range of up to 120 days; login needed; mail-only connection → calendar:false');

const M = (id, ex = {}) => ({ id, date: '2026-12-05', time: '10:00:00', dur: 60, place: '', note: '', g_event: null, g_rev: 3, contacts: { name: 'דנה כהן' }, ...ex });
d = calDeps((method, url) => method === 'DELETE' ? { ok: false, status: 410, body: {} }
  : method === 'PATCH' ? { ok: false, status: 404, body: {} } : { ok: true, status: 200, body: { id: 'new-' + d.st.calls.length } });
d.st.dirty = [M('m1'), M('m2', { g_event: 'gone' })];
j = await (await send(d, 'Bearer good', { action: 'cal_sync' })).json();
assert.deepEqual(d.st.delDone, ['old1']); assert.equal(d.st.dirtyFrom, '2026-12-02');
assert.deepEqual(d.st.calls.map(c => c.method), ['DELETE', 'POST', 'PATCH', 'POST']);
assert.deepEqual(d.st.marks.map(x => [x[0], x[2]]), [['m1', 3], ['m2', 3]]); assert.deepEqual([j.done, j.failed, j.more], [3, 0, false]);
assert.equal(d.st.calls[1].body.id, gEventId('m1')); assert.equal(gEventId('7A11-B2'), 'plm7a11b2');
// the first copy already reached Google (answer lost): 409 → update that same event, no second copy
d = calDeps((method) => method === 'POST' ? { ok: false, status: 409, body: {} } : method === 'PATCH' ? { ok: true, status: 200, body: { id: gEventId('m1') } } : { ok: true, status: 204, body: {} });
d.st.dirty = [M('m1')];
j = await (await send(d, 'Bearer good', { action: 'cal_sync' })).json();
assert.deepEqual(d.st.calls.map(c => c.method), ['DELETE', 'POST', 'PATCH']); assert.match(d.st.calls[2].url, /plmm1$/); assert.equal(d.st.calls[2].body.status, 'confirmed');
assert.deepEqual(d.st.marks, [['m1', gEventId('m1'), 3]]);
// many cancellations: "more" until the queue is empty
d = calDeps(() => ({ ok: true, status: 204, body: {} })); d.st.deletes = Array.from({ length: SYNC_BATCH }, (_, i) => ({ event_id: 'x' + i }));
j = await (await send(d, 'Bearer good', { action: 'cal_sync' })).json(); assert.equal(j.more, true);
d = calDeps((method) => method === 'PATCH' ? { ok: true, status: 200, body: { id: 'same' } } : { ok: false, status: 503, body: {} });
d.st.dirty = [M('m1', { g_event: 'same' }), M('m2'), M('m3')];
j = await (await send(d, 'Bearer good', { action: 'cal_sync' })).json();
assert.deepEqual(d.st.delDone, []); assert.deepEqual(d.st.marks, [['m1', 'same', 3]]);
assert.deepEqual(d.st.calls.map(c => c.method), ['DELETE', 'PATCH', 'POST']); assert.deepEqual([j.done, j.failed, j.more], [1, 2, false]);
d = calDeps(() => ({ ok: true, status: 200, body: { id: 'n' } })); d.st.deletes = []; d.st.dirty = Array.from({ length: SYNC_BATCH + 2 }, (_, i) => M('m' + i));
j = await (await send(d, 'Bearer good', { action: 'cal_sync' })).json(); assert.deepEqual([j.done, j.more], [SYNC_BATCH, true]);
ok('cal_sync: deletes first (gone in Google = fine); new → insert, changed → update, deleted in Google → insert again; Google down → stops, rest wait; batches of ' + SYNC_BATCH);

d = deps(); d.st.account = { email: 'l@x.com', refresh_token: 'r', scopes: 'https://www.googleapis.com/auth/calendar.events' }; d.st.rows = people(1);
r = await send(d); assert.equal((await r.json()).code, 'NO_MAIL'); assert.equal(d.st.sends.length, 0);
ok('a calendar-only connection cannot send mail (NO_MAIL)');

assert.equal((await handle(req('', { method: 'OPTIONS' }), deps())).status, 200);
assert.equal((await handle(req('?x=1'), deps())).status, 404);
ok('OPTIONS (CORS) and anything else → 404');

console.log(`\nMail function passed: ${pass}`);
