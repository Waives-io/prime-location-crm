// Edge Function "mail" (023): Leah's personal emails from her own Gmail, and the "להסרה מהרשימה" link in them.
// Pure logic with injected deps (index.ts wires Supabase / Deno; qa/mail.test.mjs runs it in Node).
//   GET  ?start=<state>        → Google's consent screen (state comes from the RPC mail_auth_begin, member only)
//   GET  ?code=…&state=…       → Google sends Leah back: keep the refresh token, back to the app (#/settings)
//   GET  ?u=<token>            → a page with one button "הסרה מהרשימה" (a GET never unsubscribes: mail scanners open links)
//   POST ?u=<token>            → unsubscribe (the button, and Gmail's one-click List-Unsubscribe-Post)
//   POST {broadcast_id}        → with Leah's login: send the next few emails of that broadcast, answer how many are left
export const SCOPES = 'openid email https://www.googleapis.com/auth/gmail.send';
export const BATCH = 8;

export const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
export const fill = (t, c) => String(t || '').replace(/\{שם\}/g, firstName(c.name));
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const validEmail = (e) => /^[^\s@<>,;:"()\[\]\\]+@[^\s@<>,;:"()\[\]\\]+\.[a-z]{2,}$/i.test(String(e || ''));

const utf8 = (s) => new TextEncoder().encode(s);
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const wrap76 = (s) => s.replace(/.{1,76}/g, '$&\r\n').trimEnd();
// a header in encoded-words of at most 75 characters (≤ 45 UTF-8 bytes each, never splitting a letter), folded onto lines
const encWord = (s) => {
  const words = []; let cur = '';
  for (const ch of String(s)) { if (utf8(cur + ch).length > 45) { words.push(cur); cur = ''; } cur += ch; }
  if (cur || !words.length) words.push(cur);
  return words.map(w => `=?UTF-8?B?${b64(utf8(w))}?=`).join('\r\n ');
};
export const b64url = (s) => b64(utf8(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// one email: plain text + RTL html, unsubscribe link at the bottom and in the headers
export function buildMime({ to, subject, text, unsubUrl }) {
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1a1a1a;text-align:right">`
    + escHtml(text).replace(/\r?\n/g, '<br>')
    + `<p style="margin-top:28px;font-size:12px;color:#888"><a href="${escHtml(unsubUrl)}" style="color:#888">לא רוצה לקבל ממני מיילים? להסרה מהרשימה</a></p></div>`;
  const plain = `${text}\n\n--\nלהסרה מהרשימה: ${unsubUrl}`;
  const B = 'pl_' + Math.random().toString(16).slice(2);
  return [
    `To: ${to}`,
    `Subject: ${encWord(subject)}`,
    'MIME-Version: 1.0',
    `List-Unsubscribe: <${unsubUrl}>`,
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    `Content-Type: multipart/alternative; boundary="${B}"`,
    '',
    `--${B}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(utf8(plain))),
    `--${B}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(utf8(html))),
    `--${B}--`, '',
  ].join('\r\n');
}

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'GET, POST, OPTIONS' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' } });
export const page = (title, body, status = 200) => new Response(`<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)}</title>
<style>body{font-family:Arial,sans-serif;background:#faf8f2;color:#1a1a1a;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
main{max-width:420px;background:#fff;border:2px solid #1a1a1a;border-radius:18px;padding:28px 22px;text-align:center}
h1{font-size:1.4rem;margin:0 0 10px}p{line-height:1.6;margin:0 0 16px}button{font:inherit;font-weight:700;background:#FFD500;border:2px solid #1a1a1a;
border-radius:999px;padding:12px 22px;cursor:pointer}</style></head><body><main><h1>${escHtml(title)}</h1>${body}</main></body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
const redirect = (url) => new Response(null, { status: 302, headers: { location: url, 'cache-control': 'no-store' } });

// the email address from Google's id_token (it came straight from Google over TLS, so its payload is trusted as is)
export function idTokenEmail(idToken) {
  try { const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
    return p.email_verified === false ? '' : String(p.email || '').toLowerCase(); } catch { return ''; }
}

export async function handle(req, d) {
  const url = new URL(req.url), q = url.searchParams, self = d.selfUrl;
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  // ── unsubscribe ──
  if (q.has('u')) {
    const token = q.get('u') || '';
    if (!/^[0-9a-f-]{36}$/i.test(token)) return page('הקישור לא תקין', '<p>אפשר פשוט להשיב למייל ולבקש הסרה.</p>', 400);
    if (req.method === 'POST') {
      await d.optOut(token);
      return page('הוסרת מהרשימה', '<p>לא יישלחו אלייך יותר מיילים מהרשימה של פריים לוקיישן.</p>');
    }
    return page('הסרה מרשימת התפוצה', `<p>ללחוץ כאן כדי לא לקבל יותר מיילים מהרשימה של פריים לוקיישן.</p>
      <form method="post" action="${escHtml(self)}?u=${escHtml(token)}"><button type="submit">הסרה מהרשימה</button></form>`);
  }

  // ── connect Gmail: to Google ──
  if (req.method === 'GET' && q.has('start')) {
    if (!d.clientId || !d.clientSecret) return page('החיבור ל־Gmail עוד לא מוכן', '<p>חסרות הגדרות של גוגל בשרת. גלי משלימה אותן, ואז אפשר לנסות שוב.</p>', 503);
    const state = q.get('start') || '';
    if (!/^[0-9a-f]{64}$/.test(state)) return page('הקישור לא תקין', '<p>חוזרים לאפליקציה ולוחצים שוב "חיבור Gmail".</p>', 400);
    const g = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    Object.entries({ client_id: d.clientId, redirect_uri: self, response_type: 'code', scope: SCOPES, access_type: 'offline',
      prompt: 'consent', state }).forEach(([k, v]) => g.searchParams.set(k, v));
    return redirect(g.href);
  }

  // ── connect Gmail: back from Google ──
  if (req.method === 'GET' && q.has('state') && (q.has('code') || q.has('error'))) {
    const back = (r) => redirect(`${d.appUrl}?mail=${r}#/settings`);
    if (!(await d.takeState(q.get('state') || ''))) return back('expired');
    if (q.has('error')) return back('cancelled');
    const t = await d.fetchJson('https://oauth2.googleapis.com/token', new URLSearchParams({ code: q.get('code') || '', client_id: d.clientId,
      client_secret: d.clientSecret, redirect_uri: self, grant_type: 'authorization_code' }));
    if (!t.ok || !t.body.refresh_token) { d.log('token exchange', t.status, t.body?.error); return back('failed'); }
    const scopes = String(t.body.scope || '').split(' ');
    if (!scopes.includes('https://www.googleapis.com/auth/gmail.send')) return back('noscope');   // she unticked "send email"
    const email = idTokenEmail(t.body.id_token || '');
    if (!email) return back('failed');
    await d.saveAccount(email, t.body.refresh_token);
    return back('ok');
  }

  // ── send the next emails of a broadcast (Leah's login) ──
  if (req.method === 'POST') {
    if (!(await d.isMember(req.headers.get('authorization') || ''))) return json({ error: 'אין הרשאה' }, 401);
    let p; try { p = await req.json(); } catch { return json({ error: 'בקשה לא תקינה' }, 400); }
    const bid = String(p?.broadcast_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(bid)) return json({ error: 'בקשה לא תקינה' }, 400);
    const b = await d.getBroadcast(bid);
    if (!b || b.channel !== 'mail') return json({ error: 'השליחה לא נמצאה' }, 404);
    const acc = await d.getAccount();
    if (!acc) return json({ error: 'המייל לא מחובר', code: 'NO_MAIL' }, 409);
    const t = await d.fetchJson('https://oauth2.googleapis.com/token', new URLSearchParams({ client_id: d.clientId, client_secret: d.clientSecret,
      refresh_token: acc.refresh_token, grant_type: 'refresh_token' }));
    if (!t.ok) {
      d.log('refresh', t.status, t.body?.error);
      if (t.body?.error === 'invalid_grant') { await d.dropAccount(); return json({ error: 'החיבור ל־Gmail פג. צריך לחבר שוב.', code: 'NO_MAIL' }, 409); }
      return json({ error: 'גוגל לא ענתה. נסי שוב בעוד דקה.' }, 502);
    }
    const access = t.body.access_token;
    const batch = await d.claim(bid, BATCH);
    let stopped = null;
    for (const c of batch) {
      if (stopped) { await d.finish(bid, c.contact_id, 'pending', null); continue; }   // back in line for the next try
      if (!validEmail(c.email)) { await d.finish(bid, c.contact_id, 'failed', 'כתובת מייל לא תקינה'); continue; }
      const raw = b64url(buildMime({ to: c.email, subject: fill(b.subject, c), text: fill(b.body, c), unsubUrl: `${self}?u=${c.mail_token}` }));
      const r = await d.fetchJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', JSON.stringify({ raw }), `Bearer ${access}`);
      if (r.ok) { await d.finish(bid, c.contact_id, 'sent', null); continue; }
      d.log('send', r.status, r.body?.error?.message);
      const reasons = (r.body?.error?.errors || []).map(e => e.reason).join(' ');
      const limit = r.status === 429 || (r.status === 403 && /rateLimit|dailyLimit|quota|userRateLimit|limitExceeded/i.test(reasons + ' ' + (r.body?.error?.message || '')));
      if (limit || r.status === 401 || r.status >= 500) {   // daily limit / rate / access expired / Google down: this one waits too
        stopped = limit ? 'limit' : 'google';
        await d.finish(bid, c.contact_id, 'pending', null);
      } else await d.finish(bid, c.contact_id, 'failed', String(r.body?.error?.message || `שגיאה ${r.status}`).slice(0, 300));   // e.g. a policy refusal: this one only
    }
    return json({ ...(await d.counts(bid)), stopped });
  }
  return page('לא נמצא', '<p>אין כאן כלום.</p>', 404);
}
