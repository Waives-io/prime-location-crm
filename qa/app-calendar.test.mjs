// Headless QA of the calendar (022): meetings in "היום" (phone, clash "!"), the after-meeting row, ticks + one "בוצע (n)"
// with one undo, a meeting summary whose follow-up lands in "היום", the "יומן" tab (week strip / month, today circle,
// picked ring, Fri/Sat grey, the day's hours), new meeting from a half hour / "+ פגישה" / the card, a new client inline,
// details (WhatsApp text without the address to a lead), cancel + undo, done without a summary + undo, and the app
// without 022. Phone size (375px), the clock fixed to Wednesday 2.12.2026 12:00. Usage: node app-calendar.test.mjs [--shots]
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screens/', import.meta.url));
const shots = process.argv.includes('--shots');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^[\\/]+/, '') || 'index.html';
  try { const body = await readFile(join(ROOT, p)); res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', hasTouch: true });
await ctx.addInitScript(() => { window.PL_APP = { govmapToken: '', features: { signing: true } }; });
await ctx.addInitScript({ path: fileURLToPath(new URL('./local-db.js', import.meta.url)) });
// today = Wed 2.12 12:00. Yossi 09:00 (ended, no summary), Mirav 15:00 and David 15:30 (they overlap), David yesterday 10:00 (not closed)
await ctx.addInitScript(() => {
  const db = PL_TEST_DB._db, [yossi, mirav, david] = db.contacts;
  PL_TEST_DB._meet({ id: 'eeeeeeee-0000-4000-8000-000000000001', contact_id: yossi.id, date: '2026-12-02', time: '09:00', place: 'המשרד' });
  PL_TEST_DB._meet({ id: 'eeeeeeee-0000-4000-8000-000000000002', contact_id: mirav.id, date: '2026-12-02', time: '15:00', place: 'שדרות לכיש 40, קריית גת' });
  PL_TEST_DB._meet({ id: 'eeeeeeee-0000-4000-8000-000000000003', contact_id: david.id, date: '2026-12-02', time: '15:30', dur: 30, place: 'שדרות לכיש 40, קריית גת' });
  PL_TEST_DB._meet({ id: 'eeeeeeee-0000-4000-8000-000000000004', contact_id: david.id, date: '2026-12-01', time: '10:00' });
});
await ctx.route(/openstreetmap|tile/, r => r.fulfill({ status: 204, body: '' }));
const page = await ctx.newPage();
await page.clock.setFixedTime(new Date('2026-12-02T12:00:00+02:00'));
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.route(/wa\.me|waze|tel:/, r => r.fulfill({ status: 204, body: '' }));

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const tab = async (v) => { const el = page.locator(`.td-tabs input[value=${v}]`);   // the tab of "היום" that holds those rows
  if (await el.count() && !(await el.isChecked())) { await page.click(`.td-tabs input[value=${v}] + span`); await page.waitForSelector(`.td-tabs input[value=${v}]:checked`); } };
const shot = async (name, full = false) => { if (shots) { await mkdir(SHOTS, { recursive: true }); await page.waitForTimeout(300); await page.screenshot({ path: SHOTS + name + '.png', fullPage: full }); } };
const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const toastAct = (label) => page.click(`#toast .toast-act:text-is("${label}")`);
const waitToast = (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#toast.show')?.textContent || ''), re.source);
const calls = (k) => page.evaluate((k) => PL_TEST_DB.calls.filter(c => c[k]).map(c => c[k]), k);
const meeting = (id) => page.evaluate((id) => PL_TEST_DB._db.meetings.find(m => m.id === id), id);
const M = (n) => `eeeeeeee-0000-4000-8000-00000000000${n}`;

try {
  await page.goto(BASE);
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.td-body');

  // ── "היום": the day's meetings ──
  await tab('meets');
  assert.match(await page.textContent('.td-sec h2'), /^פגישות \(3\)$/);
  await tab('meets');
  const meets = await page.$$eval('.td-meets li.m', ls => ls.map(l => ({ t: l.querySelector('time').textContent, past: l.classList.contains('past'), txt: l.textContent.replace(/\s+/g, ' '), clash: !!l.querySelector('.clash') })));
  assert.deepEqual(meets.map(m => [m.t, m.past, m.clash]), [['09:00עד 10:00', true, false], ['15:00עד 16:00', false, true], ['15:30עד 16:00', false, true]], 'from–to');
  assert.match(meets[1].txt, /מירב כהן\s*052-1110002\s*שדרות לכיש 40/, 'name, phone, place');
  await tab('meets');
  assert.equal(await page.locator('.td-meets li.m:nth-child(2) a[href^="tel:"]').count(), 1, 'a call button');
  await tab('meets');
  await page.click('.td-meets li.m:nth-child(2) .clash');
  assert.match(await page.textContent('#tipbox'), /חופף לפגישה עם דוד לוי ב־15:30/);
  await page.keyboard.press('Escape'); assert.equal(await page.$('#tipbox'), null);
  await tab('meets');
  await page.click('.td-meets li.m:nth-child(3) .clash'); await page.click('#tipbox [data-fix]');
  assert.equal(await page.textContent('#dlg h2'), 'עריכת פגישה'); assert.equal(await page.inputValue('#mt-time'), '15:30');
  await page.click('#dlg [data-x]');
  ok('היום: "פגישות (3)" with phone, place and a call button; an ended one is grey; overlapping ones get a red "!" → what it overlaps + "שינוי השעה"');

  // ── after the meeting: a yellow row with a tick in line with the others ──
  await tab('tasks');
  const after = await page.$$eval('.td-after', ls => ls.map(l => l.querySelector('.td-aq b').textContent));
  assert.deepEqual(after, ['איך הייתה הפגישה עם דוד לוי?', 'איך הייתה הפגישה עם יוסי אברהם?'], 'yesterday\'s one first');
  await tab('tasks');
  assert.match(await page.textContent('.td-after:first-child .td-aq small'), /1\.12 · 10:00/);
  const xs = await page.$$eval('.td-rows .tick input', ins => ins.map(i => Math.round(i.getBoundingClientRect().right)));
  assert.ok(xs.length >= 3 && xs.every(x => x === xs[0]), 'every tick on the same line: ' + xs);
  const nRows = await page.locator('.td-rows > li').count();
  assert.match(await page.textContent('[data-fold="todo"]'), new RegExp(`^לביצוע היום \\(${nRows}\\)$`), 'the count includes the meetings');
  assert.ok(await noHScroll());
  await shot('cal-today');
  ok('after a meeting: "איך הייתה הפגישה עם…?" (late ones with their date), ticks in one line, counted in "לביצוע היום (n)"');

  // ── tick two + "בוצע (2)", one undo ──
  await tab('tasks');
  await page.click(`.td-after[data-key="m:${M(1)}"] .tick`); await page.locator('.td-row .tick').first().click();
  await tab('tasks');
  assert.equal(await page.textContent('#td-bulk'), 'בוצע (2)');
  await tab('tasks');
  assert.equal(await page.$eval(`.td-after[data-key="m:${M(1)}"]`, l => l.classList.contains('sel')), true);
  await tab('tasks');
  await page.click('#td-bulk'); await waitToast(/✓ 2 סומנו כבוצעו/);
  assert.equal(await page.locator('.td-rows > li').count(), nRows - 2);
  const m1 = await meeting(M(1)); assert.ok(m1.done_at && m1.call_id, 'the meeting is closed with a "פגישה" line');
  assert.equal((await calls('bulkDone')).at(-1).meetings[0].call.type, 'פגישה');
  await toastAct('ביטול');
  await page.waitForFunction((n) => document.querySelectorAll('.td-rows > li').length === n, nRows);
  assert.equal((await meeting(M(1))).done_at, null, 'undo opens the meeting again');
  await tab('tasks');
  assert.equal(await page.isDisabled('#td-bulk'), true, 'nothing ticked after it');
  ok('two ticked → "בוצע (2)" closes both at once (the meeting writes a "פגישה" line); one "ביטול" brings both back');

  // ── the meeting's summary with a follow-up tomorrow → a row of "היום" tomorrow, highlighted ──
  await tab('tasks');
  await page.click(`.td-after[data-key="m:${M(1)}"] [data-msum]`);
  assert.equal(await page.textContent('#dlg h2'), 'סיכום הפגישה עם יוסי אברהם');
  assert.equal(await page.locator('#dlg input[name=sum-type]').count(), 0, 'no type to choose: it is a meeting');
  await page.fill('#sum-text', 'ראה את המחסן, רוצה הצעה'); await page.check('#sum-fu'); await page.fill('#sum-date', await page.evaluate(() => Today.addDays(todayISO(), 1))); await page.fill('#sum-what', 'לשלוח הצעה');
  await page.click('#sum-form button[type=submit]'); await waitToast(/הסיכום נשמר. פולואפ נוסף ל"היום" של יום חמישי, 3 בדצמבר/);
  const done = (await calls('meetingDone')).at(-1);
  assert.deepEqual([done.id, done.call.type, done.call.text, done.call.fu_date, done.call.fu_what], [M(1), 'פגישה', 'ראה את המחסן, רוצה הצעה', '2026-12-03', 'לשלוח הצעה']);
  await tab('tasks');
  assert.equal(await page.locator(`.td-after[data-key="m:${M(1)}"]`).count(), 0);
  await toastAct('הצגה');
  await page.waitForFunction(() => document.querySelector('.topbar h1')?.textContent === 'למי לפנות מחר', null, { timeout: 5000 });
  await tab('tasks');
  assert.match(await page.textContent('.td-row.fresh'), /יוסי אברהם.*לשלוח הצעה/s);
  await page.click('.td-chip-today');
  ok('meeting summary (no type chips): the follow-up becomes a row of "היום" on that day; "הצגה" opens that day with the row highlighted');

  // ── done without a summary, from the details; undo ──
  await tab('tasks');
  await page.click(`.td-after[data-key="m:${M(4)}"] .td-aq`);
  assert.equal(await page.textContent('#dlg h2'), 'דוד לוי');
  assert.match(await page.textContent('#dlg .mt-big'), /יום שלישי, 1 בדצמבר · 10:00–11:00/);
  assert.equal(await page.locator('#dlg .ico-btn.wa').count(), 0, 'no reminder for a meeting that ended');
  await page.click('#md-done'); await waitToast(/הפגישה סומנה כבוצעה/);
  await tab('tasks');
  assert.ok((await meeting(M(4))).done_at); assert.equal(await page.locator(`.td-after[data-key="m:${M(4)}"]`).count(), 0);
  await tab('tasks');
  await toastAct('ביטול'); await page.waitForSelector(`.td-after[data-key="m:${M(4)}"]`);
  ok('"✓ בוצע בלי סיכום" from the details closes it (a line in the call log); ביטול opens it again');

  // ── details of a coming meeting: WhatsApp reminder, never the address to a lead; cancel + undo ──
  await tab('meets');
  await page.click('.td-meets li.m:nth-child(3) .td-meet');
  const wa = decodeURIComponent(await page.getAttribute('#dlg .ico-btn.wa', 'href'));
  assert.match(wa, /היי דוד, מזכירה שנפגשים היום ב־15:30\./); assert.doesNotMatch(wa, /לכיש/, 'a lead: no address');
  assert.ok(await page.$('#dlg a[href*="waze.com"]'), 'Waze');
  assert.match(await page.textContent('#dlg .mt-warn'), /חופף לפגישה עם מירב כהן ב־15:00/); await shot('cal-detail');
  await page.click('#dlg [data-x]');
  await tab('meets');
  await page.click('.td-meets li.m:nth-child(2) .td-meet');
  assert.match(decodeURIComponent(await page.getAttribute('#dlg .ico-btn.wa', 'href')), /איפה: שדרות לכיש 40/, 'an owner: with the place');
  await page.click('#md-del'); await waitToast(/הפגישה עם מירב כהן בוטלה/);
  await tab('meets');
  assert.match(await page.textContent('.td-sec h2'), /^פגישות \(2\)$/);
  await tab('meets');
  assert.equal(await page.locator('.td-meets .clash').count(), 0, 'no overlap left');
  await tab('meets');
  await toastAct('ביטול'); await page.waitForFunction(() => /\(3\)/.test(document.querySelector('.td-sec h2').textContent));
  ok('details: WhatsApp reminder (a lead without the address, an owner with it), Waze, the overlap; "ביטול הפגישה" + undo');

  // ── the "יומן" tab ──
  await page.click('.bottom-nav .nav-cal'); await page.waitForSelector('#cal-tl');
  assert.equal(await page.textContent('.topbar h1'), 'יומן');
  assert.equal(await page.getAttribute('.bottom-nav .nav-cal', 'aria-current'), 'page');
  assert.match(await page.textContent('#cal-mtog'), /דצמבר 2026/);
  const wk = await page.$$eval('.cal-grid button', bs => bs.map(b => [b.querySelector('.num').textContent, b.className.trim().replace(/\s+/g, ' '), b.getAttribute('aria-pressed')]));
  assert.deepEqual(wk.map(x => x[0]), ['29', '30', '1', '2', '3', '4', '5'], 'Sunday first');
  assert.deepEqual(wk[3].slice(1), ['today', 'true']); assert.match(wk[5][1], /wkd/); assert.match(wk[6][1], /wkd/);
  assert.equal(await page.locator('.cal-grid button:nth-of-type(4) .dots i').count(), 3, 'dots = meetings');
  const evs = await page.$$eval('.cal-ev', es => es.map(e => [e.querySelector('b').textContent, e.classList.contains('past')]));
  assert.deepEqual(evs, [['יוסי אברהם', true], ['מירב כהן', false], ['דוד לוי', false]]);
  const [e2, e3] = await page.$$eval('.cal-ev:not(.past)', es => es.map(e => e.getBoundingClientRect()).map(r => ({ x: r.x, w: r.width })));
  assert.ok(e2.x + e2.w <= e3.x + 1 || e3.x + e3.w <= e2.x + 1, 'overlapping meetings side by side');
  assert.equal(await page.locator('.cal-evs .clash').count(), 2);
  assert.ok(await page.$('.cal-now'), 'a red line at now');
  assert.equal(await page.locator('.cal-slot[data-slot="11:30"]').count(), 0, 'no new meeting in the past');
  assert.ok(await noHScroll());
  await shot('cal-week');
  // pick Friday: the ring moves, today keeps its yellow circle; the hours are grey
  await page.click('.cal-grid button[data-pick="2026-12-04"]');
  assert.equal(await page.getAttribute('[data-pick="2026-12-04"]', 'aria-pressed'), 'true');
  assert.match(await page.getAttribute('[data-pick="2026-12-02"]', 'class'), /today/);
  const ring = await page.$eval('[data-pick="2026-12-04"] .num', n => getComputedStyle(n).boxShadow), sun = await page.$eval('[data-pick="2026-12-02"] .num', n => getComputedStyle(n).backgroundColor);
  assert.match(ring, /inset/); assert.equal(sun, 'rgb(255, 212, 0)');
  assert.match(await page.textContent('.cal-dayt'), /יום שישי, 4 בדצמבר · סוף שבוע/);
  assert.ok(await page.$('.cal-tl.wkend'));
  // the month
  await page.click('#cal-mtog'); assert.equal(await page.getAttribute('#cal-mtog', 'aria-expanded'), 'true');
  assert.equal(await page.locator('.cal-grid button').count(), 35);
  await page.click('[data-step="1"]'); assert.match(await page.textContent('#cal-mtog'), /ינואר 2027/); assert.equal(await page.getAttribute('#cal-mtog', 'aria-expanded'), 'true', 'stays open');
  await page.click('[data-go]'); assert.equal(await page.getAttribute('#cal-mtog', 'aria-expanded'), 'false');
  assert.equal(await page.getAttribute('[data-pick="2026-12-02"]', 'aria-pressed'), 'true');
  // swipe the hours: left-to-right = the next day
  await page.evaluate(() => { const el = document.querySelector('#cal-tl'), r = el.getBoundingClientRect(), y = r.y + 40, t = (x) => [new Touch({ identifier: 1, target: el, clientX: x, clientY: y })];
    el.dispatchEvent(new TouchEvent('touchstart', { touches: t(60), bubbles: true })); el.dispatchEvent(new TouchEvent('touchend', { changedTouches: t(260), bubbles: true })); });
  assert.equal(await page.getAttribute('[data-pick="2026-12-03"]', 'aria-pressed'), 'true');
  await page.click('[data-go]');
  ok('יומן: week strip from Sunday, today = yellow circle, picked = ring, Fri/Sat grey (and the hours), dots, month opens and stays open on ‹ ›, overlapping meetings side by side with "!", red now-line, no past slots, swipe = next day');

  // ── a half hour → a new meeting there; an owner's address fills "איפה"; a clash warns ──
  await page.$eval('.cal-slot[data-slot="15:00"]', b => b.click());   // under Mirav's block; by position it races the scroll to now
  assert.equal(await page.textContent('.cal-ghost'), '15:00–16:00', 'an hour block marks the spot');
  assert.equal(await page.locator('#mt-res [data-c]').count(), 0, 'no client list before typing (only "+ לקוח חדש")');
  await page.fill('#mt-q', 'zzz'); assert.match(await page.textContent('#mt-res'), /לא נמצא לקוח כזה/); await page.fill('#mt-q', '');
  await page.click('#dlg [data-x]'); await page.waitForFunction(() => !document.querySelector('.cal-ghost'));   // cancel leaves nothing behind
  await page.$eval('.cal-slot[data-slot="15:00"]', b => b.click());
  assert.equal(await page.textContent('#dlg h2'), 'פגישה חדשה');
  assert.deepEqual([await page.inputValue('#mt-date'), await page.inputValue('#mt-time')], ['2026-12-02', '15:00']);
  assert.equal(await page.getAttribute('[data-dur="60"]', 'aria-pressed'), 'true', 'an hour by default');
  assert.equal(await page.locator('#mt-clash .mt-warn').count(), 2, 'overlaps Mirav and David: a warning, not a block');
  await page.click('#mt-form button[type=submit]');
  assert.equal(await page.textContent('#mt-err'), 'יש לבחור עם מי הפגישה, או "+ לקוח חדש"');
  await page.fill('#mt-q', 'מירב'); await page.click('#mt-res [data-c]');
  assert.equal(await page.inputValue('#mt-place'), 'שדרות לכיש 40, קריית גת', 'an owner: the property\'s address');
  await page.fill('#mt-time', '17:00'); await page.dispatchEvent('#mt-time', 'input');
  assert.equal(await page.locator('#mt-clash .mt-warn').count(), 0);
  await page.click('[data-dur="90"]'); await shot('cal-sheet');
  await page.click('#mt-form button[type=submit]'); await waitToast(/הפגישה נקבעה: מירב כהן, יום רביעי, 2 בדצמבר ב־17:00/);
  const saved = (await calls('meetingSave')).at(-1);
  assert.deepEqual([saved.date, saved.time, saved.dur, saved.place], ['2026-12-02', '17:00', 90, 'שדרות לכיש 40, קריית גת']);
  assert.equal(await page.locator('.cal-ev').count(), 4);
  // a long press on a meeting picks it up; dragging moves it (quarter hours), with undo
  const ev = page.locator('.cal-ev[data-meet="' + M(2) + '"]'); await ev.scrollIntoViewIfNeeded(); const bb = await ev.boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + 12); await page.mouse.down(); await page.waitForTimeout(600);
  assert.ok(await page.$('.cal-ev.drag'), 'picked up');
  await page.mouse.move(bb.x + bb.width / 2, bb.y + 12 + 52 * 2, { steps: 8 }); await page.mouse.up();
  assert.equal(await page.isVisible('#dlg[open]'), false, 'the drag opens nothing');
  await toastAct('ביטול'); await page.waitForFunction((id) => PL_TEST_DB._db.meetings.find(m => m.id === id).time.startsWith('15:00'), M(2));
  ok('long press + drag moves a meeting to another hour; ביטול puts it back');
  // the same with a finger (a phone): the page must not scroll while dragging
  await page.waitForSelector('.cal-ev:not(.drag)'); await page.waitForTimeout(300);
  const ev2 = page.locator('.cal-ev[data-meet="' + M(2) + '"]'); const b2 = await ev2.boundingBox(), y1 = await page.evaluate(() => scrollY);
  const cdp = await ctx.newCDPSession(page), X = b2.x + b2.width / 2, Y = b2.y + 12;
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: X, y }] });
  await touch('touchStart', Y); await page.waitForTimeout(650);
  for (let i = 1; i <= 8; i++) await touch('touchMove', Y + i * 13);
  assert.equal(await page.evaluate(() => scrollY), y1, 'no scroll while dragging');
  await touch('touchEnd');
  await waitToast(/הוזזה ל־17:00/); assert.match((await meeting(M(2))).time, /^17:00/);
  await toastAct('ביטול'); await page.waitForFunction((id) => PL_TEST_DB._db.meetings.find(m => m.id === id).time.startsWith('15:00'), M(2));
  ok('the same drag with a finger (phone): the page does not scroll, the meeting moves');  ok('a half hour opens a new meeting at that day and time (an hour by default); "עם מי" is required; an owner fills "איפה"; a clash warns but saves');

  // ── "+ פגישה" with a new client; the past is refused ──
  await page.click('#cal-add');
  assert.deepEqual([await page.inputValue('#mt-date'), await page.inputValue('#mt-time')], ['2026-12-02', '13:00'], 'about an hour from now');
  await page.fill('#mt-time', '10:00'); await page.fill('#mt-q', 'רונית שגיא'); await page.click('#mt-res [data-newc]');
  assert.equal(await page.inputValue('#mt-nn'), 'רונית שגיא');
  await page.click('[data-k="owner"]'); await page.fill('#mt-np', '0541234567'); await page.press('#mt-np', 'Tab');
  assert.equal(await page.inputValue('#mt-np'), '054-1234567');
  await page.click('#mt-form button[type=submit]'); assert.equal(await page.textContent('#mt-err'), 'אפשר לקבוע פגישה מעכשיו והלאה');
  await page.fill('#mt-date', '2026-12-07'); await page.fill('#mt-time', '10:00');
  await page.click('#mt-form button[type=submit]'); await waitToast(/הפגישה נקבעה: רונית שגיא, יום שני, 7 בדצמבר ב־10:00. נוסף לקוח חדש/);
  const deal = (await calls('p')).length ? await page.evaluate(() => PL_TEST_DB.calls.filter(c => c.module).at(-1)) : null;
  assert.equal(deal.module, 'owner'); assert.deepEqual(deal.p.contact, { name: 'רונית שגיא', phone: '054-1234567', entity_type: 'private', company_name: null });
  assert.equal(await page.getAttribute('[data-pick="2026-12-07"]', 'aria-pressed'), 'true', 'the calendar moves to that day');
  assert.equal(await page.locator('.cal-ev').count(), 1);
  // the same mobile again: the meeting goes to the existing person, nothing new is created
  const nDeals = await page.evaluate(() => PL_TEST_DB.calls.filter(c => c.module).length);
  await page.click('#cal-add'); await page.click('#mt-q'); await page.click('#mt-res [data-newc]');
  await page.fill('#mt-nn', 'שם אחר'); await page.fill('#mt-np', '054-1234567'); await page.fill('#mt-date', '2026-12-08');
  await page.click('#mt-form button[type=submit]'); await waitToast(/רונית שגיא כבר ברשימה/);
  assert.equal(await page.evaluate(() => PL_TEST_DB.calls.filter(c => c.module).length), nDeals);
  ok('"+ פגישה": about an hour from now; a new client right there (name, mobile, owner); the past refused; the same mobile again goes to the existing client');

  // ── the card: ⋮ "קביעת פגישה" with the client set; "שיחות" lists the coming meetings ──
  await page.goto(BASE + '#/m/owner'); await page.waitForSelector('.deal-row');
  await page.click('.deal-row a:has-text("מירב כהן")'); await page.waitForSelector('.card-strip');
  await page.click('#card-menu'); await page.click('.pop button:has-text("קביעת פגישה")');
  assert.match(await page.textContent('#mt-who .mt-picked'), /מירב כהן/); assert.equal(await page.inputValue('#mt-place'), 'שדרות לכיש 40, קריית גת');
  await page.click('#dlg [data-x]');
  await page.click('[data-ctab="comm"]');
  assert.match(await page.textContent('.mt-up'), /יום רביעי, 2 בדצמבר · 15:00.*יום רביעי, 2 בדצמבר · 17:00/s);
  await page.click('.mt-up li:first-child [data-meet]'); assert.equal(await page.textContent('#dlg h2'), 'מירב כהן'); await page.click('#dlg [data-x]');
  ok('card: ⋮ "קביעת פגישה" opens with the client and the place set; "שיחות" lists the coming meetings, a tap opens one');

  assert.deepEqual(errors, []);
  ok('no console errors');

  // ── 022 not run yet → no "יומן", no meetings, the rest as before ──
  await ctx.addInitScript(() => { window.PL_TEST_NO_MEET = true; });
  await page.goto(BASE + '#/'); await page.reload(); await page.waitForSelector('.td-body');
  assert.equal(await page.locator('.bottom-nav .nav-cal').count(), 0);
  await tab('meets');
  assert.equal(await page.locator('.td-meets').count(), 0); assert.equal(await page.locator('.td-after').count(), 0);
  await tab('tasks');
  assert.ok(await page.locator('.td-row').count() > 0);
  await page.goto(BASE + '#/cal'); await page.waitForSelector('.td-body');
  ok('without 022: no "יומן" tab and no meetings; "היום" works; #/cal goes home');
} catch (e) {
  console.error(e); await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: SHOTS + 'cal-fail.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close(); server.close();
  console.log(`\nCalendar app tests passed: ${pass}`);
}
