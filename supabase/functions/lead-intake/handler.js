// Edge Function "lead-intake": a lead from a Meta form, sent by Make, becomes a draft lead (032_campaign_leads.sql).
// Pure logic, shared with qa/db-lead-intake.test.mjs. Never logs or returns a name, a phone, an email or an answer.
const MAX = 64 * 1024;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const txt = (v) => (Array.isArray(v) ? v.map(txt).filter(Boolean).join(', ') : v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')).replace(/\u0000/g, '').trim();
const keyOf = (k) => String(k).trim().toLowerCase().replace(/[?？:*"״׳']/g, '').replace(/[\s_-]+/g, '_').replace(/^_|_$/g, '');

// the form's own fields (Meta keeps English names; a Hebrew custom question comes as its text)
const FIELD = {
  name: ['full_name', 'name', 'שם_מלא', 'שם', 'שם_ושם_משפחה', 'שם_פרטי_ושם_משפחה'], first: ['first_name', 'שם_פרטי'], last: ['last_name', 'שם_משפחה'],
  phone: ['phone_number', 'phone', 'mobile', 'mobile_number', 'טלפון', 'נייד', 'טלפון_נייד', 'מספר_טלפון', 'מספר_נייד', 'מספר_הטלפון', 'פלאפון'], phone2: ['work_phone_number', 'טלפון_בעבודה'],
  email: ['email', 'email_address', 'מייל', 'אימייל', 'דואל', 'דוא_ל', 'כתובת_מייל', 'כתובת_אימייל'], company: ['company_name', 'שם_חברה', 'שם_החברה'],
};
const BY_KEY = new Map(Object.entries(FIELD).flatMap(([f, ks]) => ks.map(k => [k, f])));
const LABEL = { name: 'שם', first: 'שם פרטי', last: 'שם משפחה', phone: 'טלפון', phone2: 'טלפון בעבודה', email: 'מייל', company: 'חברה' };
const EXTRA = { city: 'עיר', street_address: 'כתובת', state: 'אזור', country: 'מדינה', post_code: 'מיקוד', zip_code: 'מיקוד', job_title: 'תפקיד', work_email: 'מייל בעבודה', date_of_birth: 'תאריך לידה', gender: 'מגדר' };
// sent by Make next to the answers: about the ad, not about the person
const META = new Set(['lead_id', 'id', 'leadgen_id', 'campaign', 'campaign_name', 'campaign_id', 'form', 'form_name', 'form_id', 'created_time', 'created_at', 'field_data',
  'ad_id', 'ad_name', 'adset_id', 'adset_name', 'page_id', 'page_name', 'platform', 'is_organic', 'partner_name']);

// "+972 050-123…", "972…", "p:+972…", 501234567 → 05…; a number of another country is not turned into an Israeli one
export function cleanPhone(raw) {
  const s = txt(raw).replace(/^p:/i, '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim(); let d = s.replace(/\D/g, '');
  if (/[a-z\u05d0-\u05ea]/i.test(s)) return '';
  if (/^00972/.test(d)) d = d.slice(5); else if (/^972/.test(d)) d = d.slice(3); else if (/^(\+|00)/.test(s)) return '';
  d = d.replace(/^0+/, ''); return d ? '0' + d : '';
}
export const okEmail = (s) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]{2,}$/.test(s);

// field_data comes as [{name, values}], as {name: value} or as the JSON text of either; what cannot be read is kept as text
function pairs(fd) {
  if (typeof fd === 'string') { const s = fd.trim(); if (!s) return []; try { fd = JSON.parse(s); } catch { return [['תשובות הטופס', s]]; } }
  if (fd == null) return [];
  if (typeof fd !== 'object') return [['תשובות הטופס', txt(fd)]];
  if (!Array.isArray(fd)) return Object.entries(fd);
  return fd.flatMap(x => x && typeof x === 'object' ? ('name' in x || 'key' in x ? [[x.name ?? x.key, x.values ?? x.value]] : Object.entries(x)) : [['תשובות הטופס', x]]);
}

export function toLead(b) {
  const first = (...ks) => { for (const k of ks) { const v = txt(b[k]); if (v) return v; } return ''; };
  const all = [...Object.entries(b).filter(([k]) => !META.has(k)), ...pairs(b.field_data)].map(([k, v]) => [txt(k), txt(v)]).filter(([, v]) => v).slice(0, 100);
  const got = {}, answers = [], extra = [];
  for (const [k, v] of all) {
    const key = keyOf(k), f = BY_KEY.get(key), q = f ? LABEL[f] : EXTRA[key] || k.replace(/_/g, ' ').trim();
    if (answers.some(x => x.q === q && x.a === v)) continue;   // the same field sent twice
    answers.push({ q, a: v });
    if (f && !got[f]) got[f] = v; else extra.push({ q, a: v });
  }
  let phoneRaw = got.phone || '';
  if (got.phone2) { if (!phoneRaw) phoneRaw = got.phone2; else extra.push({ q: LABEL.phone2, a: got.phone2 }); }
  const mail = (got.email || '').toLowerCase(), good = okEmail(mail);
  if (got.name && (got.first || got.last)) extra.push(...['first', 'last'].filter(f => got[f] && !got.name.includes(got[f])).map(f => ({ q: LABEL[f], a: got[f] })));
  return { lead_id: first('lead_id', 'leadgen_id', 'id').replace(/^l:/, ''), at: first('created_time', 'created_at') || null, campaign: first('campaign_name', 'campaign'), form: first('form_name', 'form'),
    name: got.name || [got.first, got.last].filter(Boolean).join(' '), company: got.company || '', phone: cleanPhone(phoneRaw), phone_raw: phoneRaw,
    email: good ? mail : '', email_raw: good ? '' : got.email || '', answers, extra };
}

async function sameSecret(a, b) {   // compares hashes byte by byte: the time does not depend on where they differ
  const h = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]); let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]; return d === 0;
}
async function readBody(req) {   // stops at the limit, whatever the headers say
  const chunks = []; let n = 0; const r = req.body?.getReader(); if (!r) return '';
  for (;;) { const { done, value } = await r.read(); if (done) break; n += value.length; if (n > MAX) { await r.cancel(); return null; } chunks.push(value); }
  const out = new Uint8Array(n); let i = 0; for (const c of chunks) { out.set(c, i); i += c.length; } return new TextDecoder().decode(out);
}

export async function handle(req, deps) {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  if (!deps.secret || deps.secret.length < 32) { deps.log('lead-intake: secret not set'); return json(503, { error: 'not_configured' }); }
  if (!await sameSecret(req.headers.get('x-intake-secret') || '', deps.secret)) return json(401, { error: 'unauthorized' });
  const raw = await readBody(req); if (raw === null) return json(413, { error: 'too_large' });
  let b;
  try { b = /json/i.test(req.headers.get('content-type') || '') || /^\s*\{/.test(raw) ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)); } catch { return json(400, { error: 'bad_body' }); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return json(400, { error: 'bad_body' });
  const lead = toLead(b);
  if (!/^[0-9A-Za-z_.:-]{1,100}$/.test(lead.lead_id)) return json(400, { error: 'lead_id' });
  try { const r = await deps.rpc('campaign_lead_intake', { p: lead }); return json(200, { ok: true, status: r.status, review: r.review ?? null }); }
  // only the error's code: a database message can carry the person's details. 500 → Make keeps the run and sends it again
  catch (e) { deps.log('lead-intake: database ' + (/^[0-9A-Z]{5,8}$/.test(e?.code) ? e.code : 'error')); return json(500, { error: 'not_saved' }); }
}