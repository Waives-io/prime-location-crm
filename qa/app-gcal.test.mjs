// Headless QA of Google Calendar (024): her own events grey + read-only in "היום" and "יומן" (name + hours, all-day on top),
// the clash "!" against them, the app's meetings written to Google (new / moved / cancelled), settings "חיבור גוגל (מייל + יומן)",
// and the app before she connects the calendar (a note + the connect sheet, nothing read from Google).
// Phone size (375px), the clock fixed to Wednesday 2.12.2026 12:00. Usage: node app-gcal.test.mjs [--shots]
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
await ctx.addInitScript(() => {
  const db = PL_TEST_DB._db, [, mirav] = db.contacts;
  PL_TEST_DB._meet({ id: 'eeeeeeee-0000-4000-8000-000000000002', contact_id: mirav.id, date: '2026-12-02', time: '15:00', place: 'המשרד' });
  db.mailAccount = { email: 'leah@example.com', mail: true, calendar: true };
  db.gevents = [
    { id: 'g1', title: 'רופא שיניים', s: '2026-12-02T15:30', e: '2026-12-02T16:30', allDay: false },
    { id: 'g2', title: 'יום הולדת לאמא', s: '2026-12-02', e: '2026-12-03', allDay: true },
    { id: 'g3', title: 'חוג ריקוד', s: '2026-12-03T18:00', e: '2026-12-03T19:00', allDay: false },
  ];
});
await ctx.route(/openstreetmap|tile/, r => r.fulfill({ status: 204, body: '' }));
const page = await ctx.newPage();
await page.clock.setFixedTime(new Date('2026-12-02T12:00:00+02:00'));
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const tab = async (v) => { const el = page.locator(`.td-tabs input[value=${v}]`);   // the tab of "היום" that holds those rows
  if (await el.count() && !(await el.isChecked())) { await page.click(`.td-tabs input[value=${v}] + span`); await page.waitForSelector(`.td-tabs input[value=${v}]:checked`); } };
const shot = async (name, full = false) => { if (shots) { await mkdir(SHOTS, { recursive: true }); await page.waitForTimeout(300); await page.screenshot({ path: SHOTS + name + '.png', fullPage: full }); } };
const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const calls = (k) => page.evaluate((k) => PL_TEST_DB.calls.filter(c => c[k]).map(c => c[k]), k);
const synced = () => page.evaluate(() => Object.keys(PL_TEST_DB._db.gsync || {}).sort());
const M2 = 'eeeeeeee-0000-4000-8000-000000000002';

try {
  await page.goto(BASE);
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.td-body');

  // ── "היום": her events between the meetings ──
  // the tab's count takes in her Google events before the tab is opened (Galli 2026-12-18: it read 0, then 1)
  await page.waitForFunction(() => { const s = document.querySelector('.td-tabs input[value=meets] + span');
    return s && !document.querySelector('.td-tabs input[value=meets]').checked && /\((\d+)\)/.exec(s.textContent)?.[1] ===
      String(meetsOn(todayISO()).length + gevOn(todayISO()).length) && gevOn(todayISO()).length > 0; });
  await tab('meets');
  await page.waitForSelector('.td-meets li.gev');
  await tab('meets');
  const rows = await page.$$eval('.td-meets li', ls => ls.map(l => l.textContent.replace(/\s+/g, ' ').trim()));
  assert.equal(rows.length, 3);
  assert.match(rows[0], /^כל היום\s*יום הולדת לאמא\s*יומן גוגל$/);
  assert.match(rows[1], /^15:00עד 16:00\s*מירב כהן/);
  assert.match(rows[2], /^15:30עד 16:30\s*רופא שיניים\s*יומן גוגל$/);
  await tab('meets');
  assert.match(await page.textContent('.td-sec h2'), /^פגישות \(3\)$/);
  await tab('meets');
  assert.equal(await page.locator('.td-meets li.gev button, .td-meets li.gev a').count(), 0, 'read-only');
  await tab('meets');
  await page.click('.td-meets li.m .clash');
  assert.match(await page.textContent('#tipbox'), /חופף ל"רופא שיניים" ביומן גוגל ב־15:30/);
  await page.keyboard.press('Escape');
  await shot('g1-today');
  ok('"היום": her Google events grey with name + hours ("כל היום" first), read-only; the meeting gets "!" for the clash with one');

  await page.waitForFunction(() => Object.keys(PL_TEST_DB._db.gsync || {}).length === 1);
  assert.deepEqual(await synced(), [M2]);
  const from = (await calls('gcalEvents'))[0];
  assert.deepEqual(from, ['2026-11-25', '2027-01-27']);
  ok('on opening: her events read for a week back + eight weeks ahead; the existing meeting copied to Google');

  // ── "יומן" ──
  await page.evaluate(() => { location.hash = '#/cal'; }); await page.waitForSelector('#cal-tl');
  assert.equal(await page.locator('.cal-ev.gev').count(), 1);
  assert.match(await page.textContent('.cal-ev.gev'), /רופא שיניים\s*15:30–16:30 · יומן גוגל/);
  assert.match(await page.textContent('.cal-allday'), /יום הולדת לאמא · כל היום · יומן גוגל/);
  const [ev, gev] = await Promise.all([page.locator('.cal-ev[data-meet]').boundingBox(), page.locator('.cal-ev.gev').boundingBox()]);
  assert.ok(ev.x + ev.width <= gev.x + 1 || gev.x + gev.width <= ev.x + 1, 'side by side, not on top of each other');
  assert.equal(await page.locator('.cal-gnote').count(), 0);
  assert.ok(await noHScroll());
  await shot('g2-cal');
  ok('"יומן": her event as a grey striped block beside the overlapping meeting; all-day on top; no horizontal scroll');

  await page.click('[data-pick="2026-12-03"]'); await page.waitForSelector('.cal-ev.gev');
  assert.match(await page.textContent('.cal-ev.gev'), /חוג ריקוד/);
  assert.equal(await page.locator('.cal-allday').count(), 0);
  const slot = page.locator('.cal-slot[data-slot="18:00"]'); await slot.evaluate(el => el.scrollIntoView({ block: 'center' })); await slot.click();
  await page.waitForSelector('#mt-form');
  await page.fill('#mt-q', 'יוסי'); await page.click('#mt-res [data-c]');
  assert.match(await page.textContent('#mt-clash'), /חופף ל"חוג ריקוד" ביומן גוגל ב־18:00/);
  await page.click('#mt-form button[type=submit]');
  await page.waitForFunction(() => Object.keys(PL_TEST_DB._db.gsync || {}).length === 2);
  const newId = (await synced()).find(x => x !== M2);
  ok('a tap on an hour under her event still books (warning "חופף ל…ביומן גוגל"); the new meeting goes to Google');

  // moved by dragging is covered in app-calendar; here: edit time → synced again; cancel → removed from Google
  const before = await page.evaluate((id) => PL_TEST_DB._db.gsync[id], newId);
  await page.click(`.cal-ev[data-meet="${newId}"]`); await page.click('#md-edit');
  await page.fill('#mt-time', '19:00'); await page.click('#mt-form button[type=submit]');
  await page.waitForFunction(([id, v]) => PL_TEST_DB._db.gsync[id] !== v, [newId, before]);
  await page.click(`.cal-ev[data-meet="${newId}"]`); await page.click('#md-del');
  await page.waitForFunction((id) => !(id in PL_TEST_DB._db.gsync), newId);
  ok('a changed meeting is updated in Google; a cancelled one is removed from it');

  // ── settings ──
  await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForSelector('#mail-sec');
  assert.equal(await page.textContent('#mail-sec h2'), 'חיבור גוגל (מייל + יומן)');
  assert.match(await page.textContent('#mail-sec'), /leah@example\.com[\s\S]*✓ מיילים לרשימה[\s\S]*✓ הפגישות נכנסות ליומן גוגל/);
  assert.equal(await page.locator('#mail-on').count(), 0);
  await shot('g3-settings');
  ok('settings: one Google connection (mail + calendar), both ✓, only "ניתוק"');

  // ── before she connects the calendar (connected before 024: mail only) ──
  await page.evaluate(async () => { PL_TEST_DB._db.mailAccount = { email: 'leah@example.com', mail: true, calendar: false }; PL_TEST_DB.calls.length = 0; await reload(); render(); });
  await page.waitForSelector('#mail-on');
  assert.equal((await page.textContent('#mail-on')).trim(), 'חיבור היומן');
  assert.match(await page.textContent('#mail-sec'), /✗ יומן גוגל: עוד לא מחובר/);
  await page.evaluate(() => { location.hash = '#/cal'; }); await page.waitForSelector('#cal-tl');
  assert.equal(await page.locator('.cal-ev.gev, .cal-allday').count(), 0);
  await page.click('#cal-g'); await page.waitForSelector('#g-go');
  assert.equal(await page.textContent('#dlg h2'), 'חיבור גוגל (מייל + יומן)');
  assert.match(await page.textContent('#dlg'), /מייל:[\s\S]*יומן:/);
  await shot('g4-connect');
  await page.click('#g-no');
  await page.evaluate(() => { location.hash = '#/'; }); await page.waitForSelector('.td-body');
  await tab('meets');
  assert.equal(await page.locator('.td-meets li.gev').count(), 0);
  await page.waitForTimeout(1000);
  assert.equal((await calls('gcalEvents')).length + (await calls('gcalSync')).length, 0, 'nothing asked from Google');
  ok('calendar not connected: no Google events, a note in "יומן" opens the connect sheet; settings offers "חיבור היומן"; nothing sent to Google');

  // ── Google not answering: a short note, the rest works ──
  await page.evaluate(async () => { PL_TEST_DB._db.mailAccount.calendar = true; window.PL_TEST_GCAL_FAIL = true; GEV.from = ''; await reload(); render(); });
  await tab('meets');
  await page.waitForSelector('.td-meets li.none:has-text("יומן גוגל לא נטען כרגע")');
  await tab('meets');
  assert.equal(await page.locator('.td-meets li.m').count(), 1);
  ok('Google not answering: "יומן גוגל לא נטען כרגע", meetings still shown');

  assert.deepEqual(errors, []); ok('no console errors');
} catch (e) {
  console.error(e); await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: SHOTS + 'gcal-fail.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close(); server.close();
  console.log(`\nGoogle calendar app tests passed: ${pass}`);
}
