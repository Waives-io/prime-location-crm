// Unit tests of the "היום" rules (today.js). Usage: node today.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const Today = createRequire(import.meta.url)('../today.js');
const { addDays } = Today;

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const T = '2026-12-10', GO = '2026-12-01';
const ts = (iso, h = 12) => `${iso}T${String(h).padStart(2, '0')}:00:00`;   // local noon
let n = 0;
const uid = (p) => `${p}0000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const person = (x = {}) => ({ id: uid('c'), name: 'דנה כהן', phone: '050-0000001', created_at: ts('2026-01-01'), ...x });
const lead = (c, x = {}) => ({ id: uid('a'), contact_id: c.id, contact: c, status: 'active', is_draft: false, created_at: ts('2026-01-01'), ...x });
const owner = (c, x = {}) => ({ id: uid('b'), contact_id: c.id, contact: c, status: 'active', is_draft: false, created_at: ts('2026-01-01'), ...x });
const base = (x = {}) => ({ lead: [], owner: [], calls: [], marks: [], signing: [], shares: [], matches: [], settings: { lead: 30, owner: 14, deadline: [14, 7, 3], excl: [14, 7, 3], go_live: GO }, greenAt: 75, now: new Date(ts(T)), ...x });
const kinds = (rs) => rs.map(r => r.kind).sort();

// ── follow-up ──
{
  const c = person(), l = lead(c);
  const call = { id: uid('d'), contact_id: c.id, at: '2026-12-05', type: 'שיחה', fu_date: '2026-12-08', fu_what: 'לשלוח מחיר', fu_closed_at: null };
  let rs = Today.rows(base({ lead: [l], calls: [call] }), T, T);
  assert.deepEqual(kinds(rs), ['fu'], 'an open follow-up replaces "no contact"');
  assert.equal(rs[0].late, true); assert.equal(rs[0].date, '2026-12-08'); assert.equal(rs[0].pri, 0);
  assert.equal(Today.rows(base({ lead: [l], calls: [call] }), '2026-12-11', T).length, 0, 'carried over: not on a future day');
  assert.equal(Today.rows(base({ lead: [l], calls: [{ ...call, fu_date: '2026-12-14' }] }), '2026-12-14', T)[0].kind, 'fu', 'a future follow-up shows on its day');
  assert.equal(Today.rows(base({ lead: [l], calls: [{ ...call, fu_closed_at: ts(T) }] }), T, T).length, 0, 'closed: gone (no-contact counts from the call)');
  rs = Today.rows(base({ lead: [l], calls: [call], marks: [{ key: `fu:${call.id}:2026-12-08`, status: 'snoozed', until: '2026-12-13' }] }), T, T);
  assert.equal(rs.length, 0, 'snoozed: hidden until its day');
  rs = Today.rows(base({ lead: [l], calls: [call], marks: [{ key: `fu:${call.id}:2026-12-08`, status: 'snoozed', until: '2026-12-13' }] }), '2026-12-13', T);
  assert.equal(rs[0].late, false, 'shows on the snooze day, not as late');
  ok('follow-up: due → today, overdue → red at the top; future day only its own; closed / snoozed hide; snooze moves it without "late"');
}

// ── no contact ──
{
  const many = Array.from({ length: 200 }, () => { const c = person(); return lead(c); });
  const due = many.map(l => Today.rows(base({ lead: [l] }), addDays(GO, 30), addDays(GO, 30)).length);
  assert.equal(due.reduce((a, b) => a + b, 0), 200, 'by day 30 every legacy lead is due');
  const perDay = {};
  for (let i = 1; i <= 30; i++) perDay[i] = many.filter(l => Today.rows(base({ lead: [l] }), addDays(GO, i), GO).length).length;
  const wd = (i) => new Date(addDays(GO, i) + 'T00:00:00Z').getUTCDay();
  const midweek = Object.entries(perDay).filter(([i]) => ![0, 5, 6].includes(wd(+i))).map(([, v]) => v);
  assert.ok(Math.max(...midweek) <= 20, `spread over the month, max ${Math.max(...midweek)} on a weekday`);
  assert.ok(Object.entries(perDay).every(([i, v]) => ![5, 6].includes(wd(+i)) || v === 0), 'nothing on Friday / Saturday');
  assert.equal(Object.values(perDay).reduce((a, b) => a + b, 0), 200);
  const c = person(), l = lead(c), o = owner(c);
  let rs = Today.rows(base({ lead: [l], owner: [o], calls: [{ id: uid('d'), contact_id: c.id, at: '2026-11-26', type: 'שיחה' }] }), T, T);
  assert.deepEqual(kinds(rs), ['nocontact'], 'one row per person with a lead and a property');
  assert.equal(rs[0].cadence, 14); assert.equal(rs[0].due, '2026-12-10');
  const fresh = person({ created_at: ts('2026-12-05') });
  assert.equal(Today.rows(base({ lead: [lead(fresh, { created_at: ts('2026-12-05') })] }), '2027-01-04', '2027-01-04').length, 1, 'a new client: 30 days after coming in');
  assert.equal(Today.rows(base({ lead: [lead(fresh, { created_at: ts('2026-12-05') })] }), '2027-01-03', '2027-01-03').length, 0);
  assert.equal(Today.rows(base({ lead: [lead(person(), { is_draft: true })] }), '2027-02-01', '2027-02-01').length, 0, 'drafts are skipped');
  assert.equal(Today.rows(base({ lead: [lead(person(), { status: 'closed' })] }), '2027-02-01', '2027-02-01').length, 0, 'archived are skipped');
  ok('no contact: 200 legacy leads spread over 30 days (no flood); one row per person, the shorter cadence wins; new clients count from when they came in; drafts / archive skipped');
}

// ── birthday ──
{
  const c = person({ birth_day: 8, birth_month: 12 }), l = lead(c, { needed_by: null });
  const only = (rs) => rs.filter(r => r.kind === 'bday');
  let rs = only(Today.rows(base({ lead: [l], owner: [owner(c)] }), T, T));
  assert.equal(rs.length, 1, 'once per person'); assert.equal(rs[0].late, true); assert.equal(rs[0].key, `bday:${c.id}:2026`);
  assert.equal(only(Today.rows(base({ lead: [l] }), '2026-12-16', '2026-12-16')).length, 0, 'gone a week later');
  const ny = person({ birth_day: 30, birth_month: 12 });
  assert.equal(only(Today.rows(base({ lead: [lead(ny)] }), '2027-01-03', '2027-01-03'))[0].key, `bday:${ny.id}:2026`, 'across new year');
  const feb = person({ birth_day: 29, birth_month: 2 });
  assert.equal(only(Today.rows(base({ lead: [lead(feb)] }), '2027-02-28', '2027-02-28'))[0].due, '2027-02-28', '29.2 → 28.2 in a non-leap year');
  assert.equal(only(Today.rows(base({ lead: [l], marks: [{ key: `bday:${c.id}:2026`, status: 'done', done_at: ts(T) }] }), T, T)).length, 0);
  ok('birthday: once per person, stays a week, then drops; new year and 29.2; ✓ hides');
}

// ── deadline levels ──
{
  const c = person(), l = lead(c, { needed_by: '2026-12-20' });   // 10 days left
  const dl = (x) => Today.rows(base({ lead: [l], calls: [{ id: uid('d'), contact_id: c.id, at: T, type: 'שיחה' }], ...x }), x?.day || T, x?.today || x?.day || T).filter(r => r.kind === 'deadline');
  let rs = dl();
  assert.equal(rs.length, 1); assert.equal(rs[0].tone, 'g'); assert.equal(rs[0].level, 14); assert.equal(rs[0].late, true, 'level 14 was due 6.12');
  assert.equal(rs[0].key, `deadline:${l.id}:2026-12-20:14`);
  const done14 = { key: `deadline:${l.id}:2026-12-20:14`, status: 'done', done_at: ts(T) };
  assert.equal(dl({ marks: [done14] }).length, 0, '✓ on level 14');
  rs = dl({ marks: [done14], day: '2026-12-13' });
  assert.equal(rs[0].level, 7); assert.equal(rs[0].tone, 'y'); assert.equal(rs[0].late, false, 'back at level 7, yellow');
  rs = dl({ day: '2026-12-13' });
  assert.equal(rs.length, 1, 'one row, not one per level'); assert.equal(rs[0].tone, 'y'); assert.equal(rs[0].late, true, 'not done since 14 → still red-late');
  assert.equal(dl({ marks: [{ ...done14, key: `deadline:${l.id}:2026-12-20:7` }], day: '2026-12-13' }).length, 0, '✓ at level 7 closes 14 and 7');
  rs = dl({ marks: [done14], day: '2026-12-17' }); assert.equal(rs[0].tone, 'r'); assert.equal(rs[0].level, 3);
  const moved = { ...l, needed_by: '2026-12-22' };
  assert.equal(Today.rows(base({ lead: [moved], marks: [done14] }), T, T).filter(r => r.kind === 'deadline').length, 1, 'a moved deadline is a new reminder');
  assert.equal(dl({ day: '2026-12-28' }).length, 0, 'a week after the deadline it drops');
  assert.equal(Today.rows(base({ lead: [l] }), '2026-12-13', T).filter(r => r.kind === 'deadline')[0]?.level, 7, 'future day: the level that starts that day');
  ok('deadline: appears 14 days before, colour by days left (green / yellow / red); one row per deadline; ✓ closes the levels reached, the next level brings it back; a moved date is new; drops a week after');
}

// ── exclusivity + signing ──
{
  const c = person(), o = owner(c);
  const sg = (x) => ({ id: uid('e'), kind: 'owner_order', owner_deal_id: o.id, contact_id: c.id, status: 'signed', signed_at: ts('2026-09-15'), sent_at: ts('2026-09-14'), expires_at: ts('2026-09-28'), ...x });
  const older = sg({ signed_at: ts('2026-06-01') }), last = sg();
  let rs = Today.rows(base({ owner: [o], signing: [older, last] }), T, T).filter(r => r.kind === 'excl');
  assert.equal(rs.length, 1, 'only the latest signed order'); assert.equal(rs[0].date, '2026-12-15'); assert.equal(rs[0].tone, 'y');
  assert.equal(Today.addMonths('2026-11-30', 3), '2027-02-28');
  // 020: chosen start + 3/6/9 months; a brokerage-only agreement (0) has no exclusivity and does not hide an earlier one
  rs = Today.rows(base({ owner: [o], signing: [sg({ excl_months: 6, excl_start: '2026-06-20' })] }), T, T).filter(r => r.kind === 'excl');
  assert.equal(rs[0].date, '2026-12-20');
  rs = Today.rows(base({ owner: [o], signing: [last, sg({ signed_at: ts('2026-10-01'), excl_months: 0 })] }), T, T).filter(r => r.kind === 'excl');
  assert.equal(rs.length, 1); assert.equal(rs[0].date, '2026-12-15', 'brokerage-only is skipped');
  assert.equal(Today.rows(base({ owner: [{ ...o, status: 'closed' }], signing: [last] }), T, T).filter(r => r.kind === 'excl').length, 0, 'not for an archived property');
  const wait = { id: uid('e'), kind: 'client_order', owner_deal_id: o.id, contact_id: c.id, status: 'sent', sent_at: ts('2026-12-07'), expires_at: ts('2026-12-21') };
  rs = Today.rows(base({ owner: [o], signing: [wait] }), T, T).filter(r => r.kind === 'sign');
  assert.equal(rs.length, 1); assert.equal(rs[0].due, '2026-12-09');
  assert.equal(Today.rows(base({ owner: [o], signing: [{ ...wait, sent_at: ts('2026-12-09') }] }), T, T).filter(r => r.kind === 'sign').length, 0, 'not before 2 days');
  assert.equal(Today.rows(base({ owner: [o], signing: [{ ...wait, expires_at: ts('2026-12-09') }] }), T, T).filter(r => r.kind === 'sign').length, 0, 'expired → no row');
  assert.equal(Today.rows(base({ owner: [o], signing: [{ ...wait, status: 'signed' }] }), T, T).filter(r => r.kind === 'sign').length, 0);
  ok('exclusivity: latest signed owner order + 3 months, active property only, levels like the deadline; signing: waiting ≥ 2 days, not expired / signed');
}

// ── matches + shares ──
{
  const c = person(), l = lead(c), cc = person();
  const oNew = owner(cc, { created_at: ts('2026-12-05') }), oNew2 = owner(cc, { created_at: ts('2026-12-06') }), oOld = owner(cc);
  const m = (o, score, x = {}) => ({ key: `${l.id}|${o.id}`, lead: l, owner: o, score, ...x });
  const call = { id: uid('d'), contact_id: c.id, at: T, type: 'שיחה' };
  const mt = (matches, marks = []) => Today.rows(base({ lead: [l], owner: [oNew, oNew2, oOld], calls: [call], matches, marks }), T, T).filter(r => r.kind === 'match');
  let rs = mt([m(oNew, 80), m(oNew2, 91), m(oOld, 95), m(oNew, 60)]);
  assert.equal(rs.length, 1, 'one row per lead'); assert.equal(rs[0].match.score, 91); assert.equal(rs[0].more, 1, 'an old pair (both before go-live) is not new');
  assert.equal(mt([m(oNew2, 91, { inProgress: true })]).length, 0, 'במו״מ wins');
  rs = mt([m(oNew, 80), m(oNew2, 91)], [{ key: `match:${l.id}:${oNew2.id}`, status: 'done', done_at: ts(T) }]);
  assert.equal(rs[0].match.score, 80, 'a pair marked done is gone, the rest stay');
  const sh = (x) => ({ id: uid('f'), lead_deal_id: l.id, contact_id: c.id, created_at: ts('2026-12-06'), first_opened_at: null, ...x });
  const s1 = sh(), s2 = sh({ created_at: ts('2026-12-07') });
  rs = Today.rows(base({ lead: [l], calls: [call], shares: [s1, s2, sh({ first_opened_at: ts('2026-12-07') }), sh({ created_at: ts('2026-11-01') })] }), T, T).filter(r => r.kind === 'share');
  assert.equal(rs.length, 1); assert.equal(rs[0].keys.length, 2, 'two unopened shares in one row; opened / old ones ignored');
  rs = Today.rows(base({ lead: [l], calls: [call], shares: [s1, sh({ created_at: ts(T) })] }), T, T).filter(r => r.kind === 'share');
  assert.equal(rs[0].keys.length, 1, 'a share sent today is not in the row (it is not due yet), so ✓ does not close it');
  ok('new match: score ≥ green, newer deal after go-live, grouped per lead (best + more), במו״מ / done win; unopened shares grouped per lead, after 2 days');
}

// ── done list + sort + past days ──
{
  const c = person(), l = lead(c);
  const input = base({ lead: [l], marks: [{ key: `bday:${c.id}:2026`, status: 'done', done_at: ts(T), contact_id: c.id, label: 'יום הולדת' }],
    calls: [{ id: uid('d'), contact_id: c.id, at: T, type: 'שיחה', created_at: ts(T) }, { id: uid('d'), contact_id: uid('c'), at: T, type: 'וואטסאפ', created_at: ts(T, 13) }] });
  const done = Today.doneOn(input, T);
  assert.deepEqual(done.map(x => x.label), ['וואטסאפ', 'יום הולדת'], 'a call of a person already marked is not listed twice');
  assert.equal(Today.rows(input, '2026-12-09', T).length, 0, 'past days have no rows');
  assert.equal(Today.isActiveMark({ status: 'snoozed', until: '2026-12-11' }, T), true);
  assert.equal(Today.isActiveMark({ status: 'snoozed', until: T }, T), false);
  const s = Today.settingsOf({ lead: 0, deadline: [3, 14, 7] });
  assert.equal(s.lead, 30); assert.deepEqual(s.deadline, [14, 7, 3]);
  ok('done list per day without duplicates; past days have no rows; snooze ends on its day; bad settings fall back to defaults');
}

// ── weekend: Friday / Saturday rows move to the next Sunday (Galli, 2026-12-01) ──
{
  const c = person(), l = lead(c);
  const call = (fu) => ({ id: uid('d'), contact_id: c.id, at: '2026-12-05', type: 'שיחה', fu_date: fu, fu_what: 'x', fu_closed_at: null });
  assert.deepEqual([Today.weekend('2026-12-11'), Today.weekend('2026-12-12'), Today.weekend('2026-12-13')], [true, true, false]);
  assert.deepEqual(['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14'].map(Today.workday), ['2026-12-13', '2026-12-13', '2026-12-13', '2026-12-14']);
  for (const fu of ['2026-12-11', '2026-12-12']) {
    assert.equal(Today.rows(base({ lead: [l], calls: [call(fu)] }), fu, T).length, 0, `nothing on ${fu}`);
    const rs = Today.rows(base({ lead: [l], calls: [call(fu)] }), '2026-12-13', T);
    assert.equal(rs.length, 1, `a follow-up for ${fu} shows on Sunday`); assert.equal(rs[0].date, fu, 'it keeps its own date');
  }
  // on the real Friday / Saturday the list is empty, even for rows that are late; on Sunday they are there, late ones still late
  const thu = call('2026-12-10');
  assert.equal(Today.rows(base({ lead: [l], calls: [thu] }), '2026-12-11', '2026-12-11').length, 0, 'Friday: empty');
  assert.equal(Today.rows(base({ lead: [l], calls: [thu] }), '2026-12-12', '2026-12-12').length, 0, 'Saturday: empty');
  const sun = Today.rows(base({ lead: [l], calls: [thu] }), '2026-12-13', '2026-12-13');
  assert.equal(sun.length, 1); assert.equal(sun[0].late, true, 'Thursday\'s follow-up is late on Sunday');
  const fri = Today.rows(base({ lead: [l], calls: [call('2026-12-11')] }), '2026-12-13', '2026-12-13');
  assert.equal(fri[0].late, false, 'Friday\'s follow-up is not late on Sunday');
  // "אחר כך" to a Saturday → Sunday
  const k = `fu:${thu.id}:2026-12-10`;
  assert.equal(Today.rows(base({ lead: [l], calls: [thu], marks: [{ key: k, status: 'snoozed', until: '2026-12-12' }] }), '2026-12-13', T)[0].late, false);
  // a birthday on Saturday shows on Sunday (and still for its week)
  const b = person({ birth_day: 12, birth_month: 12 });
  assert.equal(Today.rows(base({ lead: [lead(b)] }), '2026-12-13', T).filter(r => r.kind === 'bday').length, 1);
  ok('weekend: rows due on Friday / Saturday show on Sunday (keeping their own date, not late); Friday / Saturday screens are empty; snooze and birthdays follow');
}

// ── 027: a row postponed ("אחר כך") and then ✓ counts on the day it was ticked, not on the day it was postponed ──
{
  const c = person(), key = `fu:${uid('d')}:2026-12-08`;
  // postponed on the 8th to the 14th, ticked today (the 10th): mark_set overwrites the same row with done_at = now()
  const marks = [{ key, status: 'done', done_at: ts(T), contact_id: c.id, label: 'פולואפ' }];
  assert.deepEqual([Today.doneOn({ marks }, T).length, Today.doneOn({ marks }, '2026-12-08').length, Today.doneOn({ marks }, '2026-12-14').length], [1, 0, 0]);
  ok('a postponed row ticked ✓ counts on the day it was ticked');
}

// ── 027: clients loaded from a file come up in "בלי קשר" after half their cadence, spread out ──
{
  const many = Array.from({ length: 60 }, () => lead(person({ import_id: 'imp1' }), { created_at: ts(T) }));
  const day = (i) => addDays(T, i);
  const firstDue = many.map(l => [...Array(50).keys()].find(i => Today.rows(base({ lead: [l] }), day(i), day(i)).length));
  assert.ok(firstDue.every(i => i !== undefined && i > 15 && i < 50), `from half the cadence (15 of 30) on: ${firstDue}`);
  assert.ok(new Set(firstDue).size > 5, 'spread over several days, not all on one');
  ok('imported clients: first "בלי קשר" after half the cadence, spread out');
}

console.log(`\nToday tests passed: ${pass}`);
