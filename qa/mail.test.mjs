// The Edge Function "mail" (023) in Node with fake deps: the email itself, unsubscribe (GET page, POST action),
// Gmail connect (to Google and back), and sending a broadcast (login, refresh, batches, Google's limit, bad address).
// Usage: node mail.test.mjs
import assert from 'node:assert/strict';
import { handle, buildMime, fill, firstName, validEmail, b64url, idTokenEmail, BATCH } from '../supabase/functions/mail/handler.js';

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
    saveAccount: async (email, rt) => { st.saved = { email, rt }; },
    getAccount: async () => st.account,
    dropAccount: async () => { st.dropped = true; st.account = null; },
    getBroadcast: async (id) => id === BID ? { id, channel: 'mail', subject: '{שם}, נכסים', body: 'שלום {שם}\nליאה' } : null,
    claim: async (_, n) => { const b = st.rows.filter(r => r.status === 'pending').slice(0, n); b.forEach(r => r.status = 'sending'); return b; },
    finish: async (_, cid, status, error) => { st.finished.push({ cid, status, error }); Object.assign(st.rows.find(r => r.contact_id === cid), { status, error }); },
    counts: async () => { const c = { sent: 0, failed: 0, skipped: 0, pending: 0, sending: 0 }; st.rows.forEach(r => c[r.status]++); return c; },
    optOut: async (t) => { st.optOut.push(t); },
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
assert.match(g.searchParams.get('scope'), /gmail\.send/); assert.ok(!/gmail\.readonly|mail\.google\.com/.test(g.searchParams.get('scope')));
assert.equal((await handle(req('?start=xyz'), deps())).status, 400);
assert.equal((await handle(req('?start=' + 'a'.repeat(64)), deps({ clientId: '' }))).status, 503);
ok('connect: to Google with send-only scope, offline + consent; bad state 400; no client id 503');

// ── connect: back from Google ──
const back = async (q, over = {}, tok) => { const dd = deps(over); if (tok) dd.st.token = tok; const rr = await handle(req(q), dd); return { loc: rr.headers.get('location'), st: dd.st }; };
const S = 'a'.repeat(64), goodTok = () => ({ ok: true, status: 200, body: { refresh_token: 'rt', scope: 'openid https://www.googleapis.com/auth/gmail.send email', id_token: jwt({ email: 'liah@gmail.com' }) } });
let b = await back(`?code=c&state=${S}`, {}, goodTok);
assert.equal(b.loc, `${APP}?mail=ok#/settings`); assert.deepEqual(b.st.saved, { email: 'liah@gmail.com', rt: 'rt' });
assert.equal((await back(`?code=c&state=${'b'.repeat(64)}`, {}, goodTok)).loc, `${APP}?mail=expired#/settings`);
assert.equal((await back(`?error=access_denied&state=${S}`)).loc, `${APP}?mail=cancelled#/settings`);
b = await back(`?code=c&state=${S}`, {}, () => ({ ok: true, status: 200, body: { refresh_token: 'rt', scope: 'openid email', id_token: jwt({ email: 'x@y.com' }) } }));
assert.equal(b.loc, `${APP}?mail=noscope#/settings`); assert.equal(b.st.saved, null);
b = await back(`?code=c&state=${S}`, {}, () => ({ ok: false, status: 400, body: { error: 'invalid_grant' } }));
assert.equal(b.loc, `${APP}?mail=failed#/settings`); assert.equal(b.st.saved, null);
ok('back from Google: ok saves the account; expired / cancelled / send unticked / failed save nothing');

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

assert.equal((await handle(req('', { method: 'OPTIONS' }), deps())).status, 200);
assert.equal((await handle(req('?x=1'), deps())).status, 404);
ok('OPTIONS (CORS) and anything else → 404');

console.log(`\nMail function passed: ${pass}`);
