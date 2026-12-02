// Edge Function "mail" (023): Leah's personal emails from her own Gmail, and the "להסרה מהרשימה" link in them.
// Pure logic with injected deps (index.ts wires Supabase / Deno; qa/mail.test.mjs runs it in Node).
//   GET  ?start=<state>        → Google's consent screen (state comes from the RPC mail_auth_begin, member only)
//   GET  ?code=…&state=…       → Google sends Leah back: keep the refresh token, back to the app (#/settings)
//   GET  ?u=<token>            → a page with one button "הסרה מהרשימה" (a GET never unsubscribes: mail scanners open links)
//   POST ?u=<token>            → unsubscribe (the button, and Gmail's one-click List-Unsubscribe-Post)
//   POST {broadcast_id}        → with Leah's login: send the next few emails of that broadcast, answer how many are left
//   POST {action:'cal_events', from, to} → (024) her own Google events on those days (grey, read-only in the app)
//   POST {action:'cal_sync'}   → (024) write the app's changed meetings to her Google Calendar, remove deleted ones
export const MAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const SCOPES = `openid email ${MAIL_SCOPE} ${CAL_SCOPE}`;
export const BATCH = 8;
export const SYNC_BATCH = 20;
const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const TZ = 'Asia/Jerusalem';
const hasScope = (acc, s) => s === MAIL_SCOPE ? (acc.scopes == null || acc.scopes.split(' ').includes(s)) : String(acc.scopes || '').split(' ').includes(s);
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (iso, n) => { const x = new Date(iso + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// the Google event id of a meeting (025: the same in the database trigger g_event_id); Google allows 0-9 a-v
export const gEventId = (mid) => 'plm' + String(mid).toLowerCase().replace(/-/g, '');
// one app meeting as a Google event (Israel wall time); "plm" marks it as the app's, so the app never shows it twice
export function meetingEvent(m) {
  const end = new Date(Date.UTC(2000, 0, 1, ...m.time.split(':').map(Number)) + m.dur * 60e3);
  const sameDay = end.getUTCDate() === 1;
  const endT = sameDay ? end.toISOString().slice(11, 19) : '23:59:00';
  const c = m.contacts || {};
  return {
    summary: `פגישה: ${c.name || 'לקוח'}`,
    location: m.place || undefined,
    description: [c.phone ? `טלפון: ${c.phone}` : '', m.note || '', 'נקבע באפליקציה של פריים לוקיישן'].filter(Boolean).join('\n'),
    start: { dateTime: `${m.date}T${m.time.length === 5 ? m.time + ':00' : m.time}`, timeZone: TZ },
    end: { dateTime: `${m.date}T${endT}`, timeZone: TZ },
    extendedProperties: { private: { plm: m.id } },
    reminders: { useDefault: true },
  };
}
// a Google event for the app: { id, title, s, e, allDay } in Israel wall time ('YYYY-MM-DDTHH:MM'; all-day: dates, end exclusive)
export function eventRow(ev) {
  if (ev.status === 'cancelled' || ev.extendedProperties?.private?.plm) return null;
  const title = String(ev.summary || 'תפוס').slice(0, 120);
  if (ev.start?.date) return { id: ev.id, title, s: ev.start.date, e: ev.end?.date || addDays(ev.start.date, 1), allDay: true };
  if (!ev.start?.dateTime || !ev.end?.dateTime) return null;
  return { id: ev.id, title, s: ev.start.dateTime.slice(0, 16), e: ev.end.dateTime.slice(0, 16), allDay: false };
}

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
    const mail = scopes.includes(MAIL_SCOPE), cal = scopes.includes(CAL_SCOPE);
    if (!mail && !cal) return back('noscope');   // she unticked both
    const email = idTokenEmail(t.body.id_token || '');
    if (!email) return back('failed');
    await d.saveAccount(email, t.body.refresh_token, [mail && MAIL_SCOPE, cal && CAL_SCOPE].filter(Boolean).join(' '));
    if (cal) await d.gReset();   // (another) calendar: all future meetings go to it
    return back(mail && cal ? 'ok' : mail ? 'nocal' : 'nomail');
  }

  // ── send the next emails of a broadcast (Leah's login) ──
  if (req.method === 'POST') {
    if (!(await d.isMember(req.headers.get('authorization') || ''))) return json({ error: 'אין הרשאה' }, 401);
    let p; try { p = await req.json(); } catch { return json({ error: 'בקשה לא תקינה' }, 400); }
    const acc = await d.getAccount();
    // a fresh access token from the saved refresh token; null + a ready answer when Google refuses
    const access = async () => {
      const t = await d.fetchJson('https://oauth2.googleapis.com/token', new URLSearchParams({ client_id: d.clientId, client_secret: d.clientSecret,
        refresh_token: acc.refresh_token, grant_type: 'refresh_token' }));
      if (t.ok) return { token: t.body.access_token };
      d.log('refresh', t.status, t.body?.error);
      if (t.body?.error === 'invalid_grant') { await d.dropAccount(); return { res: json({ error: 'החיבור לגוגל פג. צריך לחבר שוב.', code: 'NO_MAIL' }, 409) }; }
      return { res: json({ error: 'גוגל לא ענתה. נסי שוב בעוד דקה.' }, 502) };
    };

    if (p?.action === 'cal_events' || p?.action === 'cal_sync') {
      if (!acc || !hasScope(acc, CAL_SCOPE)) return json({ calendar: false });
      const a = await access(); if (a.res) return a.res;
      const auth = `Bearer ${a.token}`;
      if (p.action === 'cal_events') {
        const from = String(p.from || ''), to = String(p.to || '');
        if (!isoDay.test(from) || !isoDay.test(to) || to < from || addDays(from, 120) < to) return json({ error: 'בקשה לא תקינה' }, 400);
        const events = [];
        let pageToken = '';
        for (let i = 0; i < 5; i++) {   // a day around each end: the app keeps only her own days (Israel time)
          const u = new URL(CAL);
          Object.entries({ timeMin: `${addDays(from, -1)}T00:00:00Z`, timeMax: `${addDays(to, 2)}T00:00:00Z`, singleEvents: 'true', orderBy: 'startTime',
            maxResults: '250', timeZone: TZ, ...(pageToken ? { pageToken } : {}) }).forEach(([k, v]) => u.searchParams.set(k, v));
          const r = await d.gapi('GET', u.href, null, auth);
          if (!r.ok) { d.log('events', r.status, r.body?.error?.message); return json({ error: 'היומן של גוגל לא נטען' }, 502); }
          for (const ev of r.body.items || []) { const row = eventRow(ev); if (row) events.push(row); }
          pageToken = r.body.nextPageToken || ''; if (!pageToken) break;
        }
        return json({ calendar: true, events });
      }
      // cal_sync: removed meetings first, then new / changed ones (from yesterday on), a few at a time
      let done = 0, failed = 0;
      const dels = await d.gDeletes(SYNC_BATCH);
      for (const g of dels) {
        const r = await d.gapi('DELETE', `${CAL}/${encodeURIComponent(g.event_id)}`, null, auth);
        if (r.ok || r.status === 404 || r.status === 410) { await d.gDeleteDone(g.event_id); done++; } else { failed++; d.log('delete', r.status, r.body?.error?.message); }
      }
      const rows = await d.gDirty(addDays(d.today(), -1), SYNC_BATCH);
      for (const m of rows) {
        // a fixed event id per meeting: a retry (lost answer, two tabs) finds the same event instead of adding a second one
        const id = gEventId(m.id), body = meetingEvent(m), patch = (eid) => d.gapi('PATCH', `${CAL}/${encodeURIComponent(eid)}`, { ...body, status: 'confirmed' }, auth);
        let r = m.g_event ? await patch(m.g_event) : null;
        if (!r || r.status === 404 || r.status === 410) {   // never copied, or deleted in Google
          r = await d.gapi('POST', CAL, { ...body, id }, auth);
          if (r.status === 409) r = await patch(id);   // already there (or deleted earlier): update it, and bring it back
        }
        if (r.ok && r.body?.id) { await d.gMark(m.id, r.body.id, m.g_rev); done++; } else { failed++; d.log('sync', r.status, r.body?.error?.message); }
        if (r.status === 401 || r.status === 429 || r.status >= 500) break;   // Google is busy: the rest wait for the next sync
      }
      return json({ calendar: true, done, failed, more: !failed && (rows.length === SYNC_BATCH || dels.length === SYNC_BATCH) });
    }

    const bid = String(p?.broadcast_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(bid)) return json({ error: 'בקשה לא תקינה' }, 400);
    const b = await d.getBroadcast(bid);
    if (!b || b.channel !== 'mail') return json({ error: 'השליחה לא נמצאה' }, 404);
    if (!acc || !hasScope(acc, MAIL_SCOPE)) return json({ error: 'המייל לא מחובר', code: 'NO_MAIL' }, 409);
    const a = await access(); if (a.res) return a.res;
    const access_ = a.token;
    const batch = await d.claim(bid, BATCH);
    let stopped = null;
    for (const c of batch) {
      if (stopped) { await d.finish(bid, c.contact_id, 'pending', null); continue; }   // back in line for the next try
      if (!validEmail(c.email)) { await d.finish(bid, c.contact_id, 'failed', 'כתובת מייל לא תקינה'); continue; }
      const raw = b64url(buildMime({ to: c.email, subject: fill(b.subject, c), text: fill(b.body, c), unsubUrl: `${self}?u=${c.mail_token}` }));
      const r = await d.fetchJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', JSON.stringify({ raw }), `Bearer ${access_}`);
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
