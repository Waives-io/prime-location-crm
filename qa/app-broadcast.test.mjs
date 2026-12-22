// Headless QA of "שליחה לתפוצה" and loading clients from a file (023), phone size (375px):
// the button in the list, filters + ticks, the message (+ שם פרטי, + חתימה, preview), WhatsApp one by one + its log,
// the card lines, Gmail connect (draft kept), personal emails + Google's daily limit + "המשך שליחה",
// CSV and Excel import (column guess, check, new category, duplicates, load as drafts, undo), and the app while 023 is not run.
// Needs the internet for SheetJS (cdn.sheetjs.com). Usage: node app-broadcast.test.mjs [--shots]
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
// seed: Yossi and Mirav have an email, David has none; a 4th lead with an email; Gmail connected only when the test says so
await ctx.addInitScript(() => {
  const db = PL_TEST_DB._db, [yossi, mirav, david] = db.contacts;
  yossi.email = 'yossi@example.com'; mirav.email = 'mirav@example.com';
  db.lead[2].status = 'active';   // David's lead back to active, so he is in the list
  const src = db.options.find(o => o.list_key === 'lead_source'); if (src) { yossi.lead_source_id = src.id; }
  db.contacts.push({ id: '11111111-0000-4000-8000-000000000004', phone: '053-1110004', name: 'רונית שמש', entity_type: 'private', email: 'ronit@example.com', created_at: new Date().toISOString() });
  db.lead.push({ id: '11111111-0000-4000-8000-0000000000d4', contact_id: '11111111-0000-4000-8000-000000000004', lead_date: '2026-11-01', status: 'active', closed_at: null, custom: {}, created_at: '2026-11-01T08:00:00Z' });
  try { if (sessionStorage.getItem('qa-mail')) db.mailAccount = { email: 'leah@example.com', connected_at: new Date().toISOString() }; } catch {}
  window.PL_TEST_NO_BC = (() => { try { return !!sessionStorage.getItem('qa-no-bc'); } catch { return false; } })();
});
await ctx.route(/openstreetmap|tile/, r => r.fulfill({ status: 204, body: '' }));
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.route(/api\.whatsapp\.com/, r => r.fulfill({ status: 204, body: '' }));
ctx.on('page', p => { if (p !== page) p.close(); });   // WhatsApp opens in a new tab: closed

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const shot = async (name, full = false) => { if (shots) { await mkdir(SHOTS, { recursive: true }); await page.waitForTimeout(300); await page.screenshot({ path: SHOTS + name + '.png', fullPage: full }); } };
const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const waitToast = (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#toast.show')?.textContent || ''), re.source, { timeout: 8000 });
const names = () => page.$$eval('.bc-rows li b', ls => ls.map(l => l.firstChild.textContent.trim()));
const calls = () => page.evaluate(() => PL_TEST_DB.calls);
const fileOf = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from('﻿' + text, 'utf8') });

try {
  await page.goto(BASE + '#/m/lead');
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.bc-send');

  // ── the list: one button, the count ──
  assert.equal(await page.locator('a.bc-send').count(), 1);
  assert.match(await page.textContent('.bc-bar'), /\d/);
  // option א: yellow, in the top bar next to "+ מתעניין", the whole bar fits at 375px; the same on the owners tab
  const tb = await page.evaluate(() => { const b = document.querySelector('a.bc-send'), add = document.querySelector('.topbar .add-btn'), bar = document.querySelector('.topbar');
    const r = [...bar.children].map(x => x.getBoundingClientRect()).filter(x => x.width);
    const overlap = r.some((a, i) => r.some((c, j) => j > i && a.left < c.right - 1 && c.left < a.right - 1));
    return { inBar: !!b.closest('.topbar'), next: b.parentElement === add.parentElement, yellow: getComputedStyle(b).backgroundColor === getComputedStyle(add).backgroundColor, text: b.innerText.trim(),
      overlap, fits: r.every(x => x.left >= 0 && x.right <= innerWidth) }; });
  assert.deepEqual(tb, { inBar: true, next: true, yellow: true, text: 'תפוצה', overlap: false, fits: true }, JSON.stringify(tb));
  await page.click('.tab-strip a[href="#/m/owner"]'); await page.waitForSelector('.topbar a.bc-send');
  await shot('bc-0-topbar', true);
  await page.click('.tab-strip a[href="#/m/lead"]'); await page.waitForSelector('.topbar a.bc-send');
  ok('clients list: one "תפוצה" button, yellow, next to "+ מתעניין" in the top bar (fits at 375px), and a count');

  // ── step 1: recipients ──
  await page.click('a.bc-send'); await page.waitForSelector('.bc-rows');
  assert.deepEqual((await names()).sort(), ['דוד לוי', 'יוסי אברהם', 'רונית שמש', 'מירב כהן'].sort());
  assert.match(await page.textContent('.bc-rows'), /אין מייל/);
  assert.match(await page.textContent('.bc-flt'), /קטגוריה: הכול[\s\S]*מקור: הכול/); assert.ok(await noHScroll());
  await shot('bc-1a-default');
  await page.click('[data-ft="owner"]'); await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 3);
  assert.ok(!(await names()).includes('מירב כהן'));
  await page.click('[data-ft="owner"]'); await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 4);
  ok('step 1: all clients by default (leads and owners), "בעלים" takes owners out, "אין מייל" shown');
  await page.click('[data-ft="lead"]'); await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 1);
  await page.click('[data-ft="owner"]'); await page.waitForSelector('.toast.show, #toast.show');
  assert.equal(await page.locator('.bc-rows li').count(), 1);
  ok('at least one type stays on');
  await page.click('[data-ft="lead"]'); await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 4);
  await page.click('[data-fa]'); await page.waitForSelector('.bc-rows li.state');
  await page.click('[data-fa]'); await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 4);
  ok('active / archive filter');
  await page.click('[data-fs="srcs"]'); await page.waitForSelector('#src-form');
  await page.locator('#src-form input').first().check(); await page.click('#src-form button[type=submit]');
  await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 1);
  assert.deepEqual(await names(), ['יוסי אברהם']);
  await page.click('[data-fs="srcs"]'); await page.click('#src-clear'); await page.click('#src-form button[type=submit]');
  await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 4);
  ok('source filter (sheet, clear)');
  await page.click('[data-ft="owner"]'); await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 3);
  await page.locator('.bc-rows input[aria-label="רונית שמש"]').uncheck();
  await page.waitForFunction(() => /נבחרו\s*2\s*מתוך\s*3/.test(document.querySelector('.bc-sel').textContent));
  assert.ok(await noHScroll());
  await shot('bc-1-recipients');
  ok('untick one: 2 of 3, no horizontal scroll');

  // ── step 2: the message ──
  await page.click('#bc-next'); await page.waitForSelector('#bc-txt');
  assert.ok(await page.isDisabled('#bc-send'));
  await page.fill('#bc-txt', 'היי '); await page.click('[data-ins="{שם}"]'); await page.type('#bc-txt', ', חג שמח!'); await page.click('.bc-ins [data-ins]:nth-child(2)');
  assert.equal(await page.inputValue('#bc-txt'), 'היי {שם}, חג שמח!\nליאה, פריים לוקיישן');
  assert.match(await page.textContent('#bc-pv'), /^היי (דוד|יוסי), חג שמח!/);
  assert.match(await page.textContent('#bc-send'), /\(2\)/);
  await shot('bc-2-message');
  ok('step 2: + שם פרטי, + חתימה, preview with the first name');

  // mail: David has no email → warning + the WhatsApp way out; subject needed
  await page.click('[data-ch="mail"]'); await page.waitForSelector('#bc-subj');
  assert.match(await page.textContent('.bc-warn'), /ל־1 מהנבחרים אין מייל.*דוד לוי/s);
  assert.ok(await page.isDisabled('#bc-send'));
  await page.fill('#bc-subj', '{שם}, עדכון'); assert.ok(!(await page.isDisabled('#bc-send')));
  assert.match(await page.textContent('#bc-pv'), /יוסי, עדכון[\s\S]*להסרה מהרשימה/);
  assert.match(await page.textContent('#bc-send'), /שליחת 1 מיילים/);
  ok('mail: no-email warning, subject required, preview with the unsubscribe line');
  await page.click('.bc-warn [data-ch="wa"]'); await page.waitForSelector('#bc-send:has-text("וואטסאפ")');
  ok('"לשלוח לכולם בוואטסאפ במקום" switches back');

  // ── step 3: WhatsApp one by one ──
  await page.click('#bc-send'); await page.waitForSelector('.bc-wacard');
  const first = await page.textContent('.bc-wacard h2');
  assert.match(await page.getAttribute('#wa-open', 'href'), /^https:\/\/api\.whatsapp\.com\/send\/\?phone=972\d+&text=/);
  assert.equal(await page.locator('#wa-next').count(), 0);   // before WhatsApp was opened there is only "דילוג"
  await page.click('#wa-open'); await page.waitForSelector('#wa-next:text-is("נשלח, לבא בתור")');
  await page.click('#wa-next'); await page.waitForFunction((n) => document.querySelector('.bc-wacard h2')?.textContent !== n, first);
  const second = await page.textContent('.bc-wacard h2');
  await page.click('#wa-skip'); await page.waitForSelector('.bc-ok');
  // a skip can be taken back: from the list, and from the toast
  await page.click('[data-unskip]'); await page.waitForSelector('.bc-wacard'); assert.equal(await page.textContent('.bc-wacard h2'), second);
  assert.match(await page.textContent('.bc-prev'), /חג שמח/);
  await page.click('#wa-skip'); await page.waitForSelector('.bc-ok'); await shot('bc-3-wa', true);
  await page.click('#toast .toast-act'); await page.waitForSelector('.bc-wacard'); assert.equal(await page.textContent('.bc-wacard h2'), second);
  ok('a skipped client goes back to the queue (list button, toast), with the same text');
  await page.click('#wa-skip'); await page.waitForSelector('.bc-ok');
  assert.match(await page.textContent('.bc-st'), /✓ נשלח[\s\S]*דולג/);
  await page.click('#wa-fin'); await waitToast(/נרשם: וואטסאפ ל־1/);
  assert.match(page.url(), /#\/m\/lead$/);
  const wa = (await calls()).find(c => c.waLog).waLog;
  assert.equal(wa.to.length, 2); assert.equal(wa.sent.length, 1); assert.match(wa.body, /חג שמח[\s\S]*\n\nלהסרה השב 1$/);
  ok('WhatsApp: open → "נשלח, לבא בתור", skip, finish logs 1 sent of 2');
  const lines = await page.evaluate(() => [...new Set(S.data.lead.map(d => d.contact_id))].map(id => bcLinesOf(id).length));
  assert.equal(lines.reduce((a, b) => a + b, 0), 1);
  ok('the card "תקשורת" gets one line for the one who got it');

  // log: "שליחות קודמות"
  await page.click('a.bc-send'); await page.click('#bc-log'); await page.waitForSelector('.bc-log li');
  assert.match(await page.textContent('.bc-log'), /וואטסאפ · נשלח ל־1/);
  await page.click('.bc-log [data-b]'); await page.waitForSelector('#lg-back');
  assert.match(await page.textContent('#dlg .bc-st'), /✓ נשלח[\s\S]*לא נשלח/);
  assert.equal(await page.locator('#lg-go').count(), 0);
  await page.click('#lg-back'); await page.click('#lg-x');
  ok('"שליחות קודמות": the list and who got it');

  // leaving mid-way logs automatically
  await page.click('#bc-next'); await page.fill('#bc-txt', 'בדיקה 😊 {שם}'); await page.click('#bc-send'); await page.waitForSelector('.bc-wacard');
  await page.click('#wa-open'); await page.click('#wa-next');
  await page.evaluate(() => { location.hash = '#/m/owner'; });
  await page.waitForFunction(() => PL_TEST_DB.calls.filter(c => c.waLog).length === 2 && S.data.broadcasts.length === 2, null, { timeout: 5000 });
  ok('leaving the WhatsApp screen logs what was sent');
  // … and the queue waits: "תפוצה" goes on from the same place, also after the app was closed (the storage has ids only)
  await page.click('a.bc-send'); await page.waitForSelector('.bc-wacard');
  assert.match(await page.textContent('.bc-count'), /נשלחו\s*1\s*מתוך\s*4/); assert.match(await page.textContent('.bc-prev'), /בדיקה 😊/);
  assert.ok((await page.getAttribute('#wa-open', 'href')).includes(encodeURIComponent('😊')));
  await shot('bc-3b-resumed', true);
  const kept = await page.evaluate(() => localStorage.getItem('pl-bc-run'));
  assert.ok(!/05\d-|יוסי|דוד|רונית|מירב/.test(kept), kept);
  await page.evaluate(() => { BC = BC_FRESH(); bcRestored = false; return render(); });   // as after a reload (the mock db is new on a real one)
  await page.waitForSelector('.bc-wacard'); assert.match(await page.textContent('.bc-count'), /נשלחו\s*1\s*מתוך\s*4/);
  await page.click('#wa-open'); await page.waitForSelector('#wa-next'); await page.click('#wa-next');
  await page.click('#wa-fin'); await waitToast(/נרשם: וואטסאפ ל־2/);
  const parts = (await calls()).filter(c => c.waLog).slice(1).map(c => c.waLog);
  assert.deepEqual(parts.map(p => p.sent.length), [1, 1]); assert.notEqual(parts[0].sent[0], parts[1].sent[0]);   // nobody is logged twice
  assert.equal(await page.evaluate(() => localStorage.getItem('pl-bc-run')), null);
  ok('the queue and the text survive leaving and closing the app; the rest is logged once; then all is cleared');

  // ── mail: not connected → connect sheet, the draft is kept for the way back ──
  await page.evaluate(() => { location.hash = '#/m/lead'; }); await page.click('a.bc-send');
  await page.click('[data-ft="owner"]'); await page.waitForSelector('[data-ft="owner"][aria-pressed="false"]');   // leads only, as below
  await page.click('#bc-next');
  await page.click('[data-ch="mail"]'); await page.fill('#bc-subj', '{שם}, נכסים חדשים'); await page.fill('#bc-txt', 'שלום {שם}');
  await page.click('#bc-send'); await page.waitForSelector('#g-go');
  await shot('bc-4-connect');
  await page.evaluate(() => { PL_TEST_DB.mailStartUrl = () => '#/settings'; });
  await page.click('#g-go'); await page.waitForFunction(() => location.hash === '#/settings');
  const draft = await page.evaluate(() => JSON.parse(sessionStorage.getItem('pl-bc-draft')));
  assert.equal(draft.subj, '{שם}, נכסים חדשים'); assert.equal(draft.ch, 'mail');
  ok('mail without Gmail: connect sheet, the message is kept');
  // back from Google (?mail=ok): the db now has the account (reload re-seeds it)
  await page.evaluate(() => sessionStorage.setItem('qa-mail', '1'));
  await page.goto(BASE + '?mail=ok#/settings'); await page.waitForSelector('#bc-subj');
  assert.equal(await page.inputValue('#bc-subj'), '{שם}, נכסים חדשים');
  assert.ok(!/mail=ok/.test(page.url()));
  await waitToast(/גוגל חובר: leah@example.com/);
  ok('back from Google: "גוגל חובר", back to the same message');

  // ── personal emails, then Google's daily limit and "המשך שליחה" ──
  await page.click('#bc-send'); await page.waitForSelector('#mp-go');
  assert.match(await page.textContent('#dlg h2'), /לשלוח 2 מיילים\?/);
  await page.evaluate(() => { window.PL_TEST_MAIL_LIMIT = 1; });
  await page.click('#mp-go'); await waitToast(/גוגל הגביל את השליחה להיום\. 1 ממתינים/);
  let out = await page.evaluate(() => PL_TEST_DB._db.mailOut);
  assert.equal(out.length, 1); assert.match(out[0].subject, /^(יוסי|רונית|מירב), נכסים חדשים$/); assert.ok(!/\{שם\}/.test(out[0].body));
  ok('2 personal emails: the first goes, Google\'s limit stops the second');
  await page.evaluate(() => { window.PL_TEST_MAIL_LIMIT = null; });
  await page.click('#bc-log'); await page.click('.bc-log [data-b]'); await page.waitForSelector('#lg-go');
  assert.match(await page.textContent('#lg-go'), /המשך שליחה \(1\)/);
  await page.click('#lg-go'); await waitToast(/נשלחו 2 מיילים/);
  out = await page.evaluate(() => PL_TEST_DB._db.mailOut); assert.equal(out.length, 2);
  assert.equal(new Set(out.map(o => o.to)).size, 2);
  ok('"המשך שליחה" sends the rest, each one once');

  // ── settings: the mail section, disconnect ──
  await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForSelector('#mail-sec');
  assert.match(await page.textContent('#mail-sec'), /leah@example\.com/);
  page.once('dialog', d => d.accept()); await page.click('#mail-off'); await page.waitForSelector('#mail-on');
  ok('settings: shows the connected Gmail, disconnect');

  // ── import: CSV ──
  const csv = ['שם,טלפון נייד,מייל,קטגוריית נכס,מאיפה הגיע,חברה,טלפון נוסף,קוד פנימי',   // "הערות" is known since 029
    'אבי בדיקה,050-2220001,AVI@Example.com,  רכב ,פייסבוק,אבי בע"מ,08-6812345',
    'יוסי כפול,054-1110001,y@example.com,רכב,פייסבוק,,',
    'בלי מייל,050-2220002,,רכב,פייסבוק,,',
    'שרה חדשה,+972 52 2220003,sara@example.com,חניון,שלט,,',
    'כפולה בקובץ,050-2220001,x@example.com,רכב,פייסבוק,,',
    'קווי בלבד,03-5551234,,רכב,,,',
    'בלי מקור,050-2220004,,רכב,,,'].join('\r\n');
  await page.setInputFiles('#im-file', fileOf('לקוחות.csv', csv)); await page.waitForSelector('[data-map]', { timeout: 20000 });
  const map = await page.$$eval('[data-map]', s => s.map(x => x.value));
  assert.deepEqual(map, ['name', 'phone', 'email', 'cat', 'src', 'company', 'phone2', '']);   // an unknown column → the matching screen shows
  assert.match(await page.textContent('.im-file'), /לקוחות\.csv/);
  assert.ok(await noHScroll());
  await shot('im-1-map', true);
  ok('CSV: columns guessed (name, phone, email, category, source, company, phone 2)');
  await page.selectOption('[data-map="2"]', ''); await page.waitForSelector('#im-next:not([disabled])');
  await page.selectOption('[data-map="1"]', ''); await page.waitForSelector('#im-next:not([disabled])');
  ok('email and phone are not required (every row loads)');
  for (const i of [0, 5, 6]) await page.selectOption(`[data-map="${i}"]`, '');
  await page.waitForSelector('#im-next[disabled]');
  assert.match(await page.textContent('.bc-warn'), /שם, חברה או טלפון/);
  for (const [i, v] of [[0, 'name'], [1, 'phone'], [2, 'email'], [5, 'company'], [6, 'phone2']]) await page.selectOption(`[data-map="${i}"]`, v);
  assert.equal(await page.getAttribute('[data-ty="lead"]', 'aria-pressed'), 'true');
  ok('only a name, company or phone column is needed; without a type column the default is מתעניינים');
  await page.click('#im-next'); await page.waitForSelector('.im-sum');
  assert.match(await page.textContent('.im-sum'), /7\s*שורות בקובץ\s*5\s*ייטענו\s*2\s*לא ייטענו/);
  assert.match(await page.textContent('.im-new'), /חניון[\s\S]*שלט[\s\S]*נטען מאקסל/);
  assert.equal(await page.locator('[data-add]').count(), 0);
  const trs = () => page.$$eval('.im-table tbody tr', rs => rs.map(r => [...r.cells].map(c => c.textContent.replace(/\s+/g, ' ').trim())));
  const issues = await page.$$eval('.im-table:not(.dups) tbody tr', rs => rs.map(r => [...r.cells].map(c => c.textContent.replace(/\s+/g, ' ').trim())));
  assert.deepEqual(issues.map(r => r[0]), ['7']);   // the row number in the file is the key; no email / no source is not a gap
  assert.deepEqual(issues.find(r => r[0] === '7').slice(1, 4), ['קווי בלבד', 'חסר', '03-5551234']);
  // who does not load and why: יוסי (in the app, a link to the card) + the twin in the file
  const dups = await page.$$eval('.im-table.dups tbody tr', rs => rs.map(r => [...r.cells].map(c => c.textContent.replace(/\s+/g, ' ').trim())));
  assert.deepEqual(dups.map(r => r[0]), ['3', '6']); assert.match(dups[0][2], /^כבר באפליקציה\s*יוסי אברהם · מתעניין$/); assert.match(dups[1][2], /^פעמיים בקובץ\s*אותו נייד כמו בשורה \d$/);
  assert.match(await page.getAttribute('.im-table.dups a', 'href'), /^#\/m\/lead\//);
  await page.click('.im-table.dups a'); await page.waitForSelector('.card-head'); await page.click('.topbar a.back'); await page.waitForSelector('.im-table.dups');
  await shot('im-2-check', true);
  ok('check: 5 to load (no email / no source / no mobile are fine), 2 duplicates, the landline-only row first marked "חסר נייד"; new category + sources are created');
  await page.click('#im-load'); await page.waitForSelector('.bc-ok'); await waitToast(/נטענו 5 לקוחות/);
  const imp = (await calls()).find(c => c.import).import;
  assert.equal(imp.rows.length, 5);
  const avi = imp.rows.find(r => r.name === 'אבי בדיקה'), sara = imp.rows.find(r => r.name === 'שרה חדשה'), nosrc = imp.rows.find(r => r.name === 'בלי מקור'), land = imp.rows.find(r => r.name === 'קווי בלבד');
  assert.equal(avi.email, 'avi@example.com'); assert.equal(avi.company, 'אבי בע"מ'); assert.equal(sara.phone, '052-2220003'); assert.equal(sara.cat, 'חניון');
  assert.equal(nosrc.src, 'נטען מאקסל'); assert.equal(nosrc.email, '');
  assert.deepEqual([land.phone, land.phone2], ['', '03-5551234']);
  const db1 = await page.evaluate(() => ({ c: PL_TEST_DB._db.contacts.filter(c => c.import_id).map(c => c.entity_type), cat: PL_TEST_DB._db.options.some(o => o.value === 'חניון'),
    drafts: PL_TEST_DB._db.lead.filter(d => d.is_draft).length }));
  const full = imp.rows.filter(r => r.name && /^05/.test(r.phone) && r.email).length;   // name + mobile + email → a regular client (027)
  assert.ok(full >= 1 && full < 5, String(full));
  assert.deepEqual(db1.c.sort(), ['company', 'private', 'private', 'private', 'private']); assert.ok(db1.cat); assert.equal(db1.drafts, 5 - full);
  assert.match(await page.locator('.bc-body .hint').innerText(), new RegExp(`${full} עם שם, נייד ומייל נכנסו כלקוחות רגילים[\\s\\S]*${5 - full} שחסר בהם`));
  await shot('im-3-done');
  ok('load: name + mobile + email → regular clients, the rest drafts (company / private), email lower-cased, +972 normalised, "חניון" added, no source → "נטען מאקסל", landline → טלפון נוסף');
  await page.click('#toast .toast-act'); await waitToast(/הטעינה בוטלה: 5 לקוחות הוסרו/);
  assert.equal(await page.evaluate(() => PL_TEST_DB._db.contacts.filter(c => c.import_id).length), 0);
  await page.waitForFunction(() => /5\s*ייטענו/.test(document.querySelector('.im-sum')?.textContent || ''));
  ok('undo removes them and goes back to the check of the same file');
  await page.click('#im-load'); await page.waitForSelector('#im-list');
  await page.click('#im-list'); await page.waitForFunction(() => location.hash === '#/m/lead' && /קווי בלבד/.test(document.querySelector('.main')?.textContent || ''));
  assert.match(await page.textContent('.tabs, .main'), /טיוטות/);
  ok('"לרשימת הלקוחות" opens the drafts with the new clients');
  const landRow = page.locator('.deal-row', { hasText: 'קווי בלבד' });
  assert.match(await landRow.textContent(), /מקובץ[\s\S]*חסר נייד/);
  assert.equal(await page.locator('.deal-row', { hasText: 'אבי בדיקה' }).count(), 0, 'name + mobile + email: not a draft');
  await shot('im-5-list', true);
  ok('list: imported rows carry "מקובץ", the one without a mobile also "חסר נייד"');
  await landRow.locator('a').click(); await page.waitForSelector('.card-head');
  assert.match(await page.textContent('.card-head'), /חסר נייד[\s\S]*הוספת נייד[\s\S]*מקובץ ·/);
  assert.equal(await page.locator('.card-head .ico-btn.wa').count(), 0);
  await shot('im-6-card');
  await page.click('.card-head .add-mob'); await page.waitForSelector('#nomob-note');
  await page.fill('#name', 'קווי בלבד בע"פ'); await page.click('#save'); await waitToast(/השינויים נשמרו/);
  const c1 = await page.evaluate(() => PL_TEST_DB._db.contacts.find(c => c.phone2 === '03-5551234'));
  assert.equal(c1.name, 'קווי בלבד בע"פ'); assert.equal(c1.phone ?? null, null);
  ok('card: "חסר נייד" + "הוספת נייד", no WhatsApp; the edit saves without a mobile (warning shown)');
  await page.waitForSelector('.card-head .add-mob'); await page.click('.card-head .add-mob'); await page.waitForSelector('#nomob-note');
  await page.fill('#phone', '050-2220009'); await page.click('#save');
  await page.waitForFunction((id) => PL_TEST_DB._db.contacts.find(c => c.id === id)?.phone, c1.id);   // the toast of the first save may still show
  const c2 = await page.evaluate((id) => PL_TEST_DB._db.contacts.find(c => c.id === id), c1.id);
  assert.equal(c2.phone, '050-2220009'); assert.equal(c2.phone2, '03-5551234');
  await page.waitForSelector('.card-head .ico-btn.wa');
  ok('adding a mobile later keeps the same client (no duplicate) and brings back WhatsApp');

  // ── import: Excel with a type column (owners) ──
  await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForSelector('#im-drop');
  const xlsx = await page.evaluate(() => { const ws = XLSX.utils.aoa_to_sheet([['לקוחות פריים'], [], ['שם לקוח', 'נייד', 'דוא"ל', 'סוג נכס', 'מקור', 'סוג לקוח'],
    ['גיל אקסל', '0541239999', 'gil@example.com', 'רכב', 'פייסבוק', 'בעלים'], ['נוי אקסל', '0541238888', 'noy@example.com', 'רכב', 'פייסבוק', 'זר']]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'א'); return Array.from(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))); });
  await page.setInputFiles('#im-file', { name: 'בעלים.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(xlsx) });
  await page.waitForSelector('.im-sum');   // every column known: no matching step
  assert.equal(await page.locator('[data-map], .bc-steps').count(), 0);
  assert.equal(await page.getAttribute('.topbar a.back', 'href'), '#/settings');
  assert.equal(await page.locator('.im-table').count(), 0);   // nothing missing: no table, only the count
  assert.match(await page.textContent('.im-sum'), /2\s*ייטענו/);
  await page.click('#im-load'); await page.waitForSelector('#im-list');
  const gil = await page.evaluate(() => { const c = PL_TEST_DB._db.contacts.find(x => x.name === 'גיל אקסל'); return PL_TEST_DB._db.owner.find(d => d.contact_id === c.id); });
  assert.ok(gil && gil.is_draft === false, 'name + mobile + email: a regular owner');
  assert.ok(await page.evaluate(() => { const c = PL_TEST_DB._db.contacts.find(x => x.name === 'נוי אקסל'); return PL_TEST_DB._db.lead.some(d => d.contact_id === c.id); }));
  await page.click('#im-list'); await page.waitForFunction(() => location.hash === '#/m/lead');
  ok('Excel: title rows skipped, a type column (בעלים → owner, an unknown type → מתעניין)');

  // ── import: a file like Leah's first one (two phone columns, no source, a new category) ──
  await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForSelector('#im-drop');
  const fx = await page.evaluate(() => { const ws = XLSX.utils.aoa_to_sheet([['שם', 'שם חברה', 'טלפון 1', 'טלפון 2', 'קטגוריה', 'מייל'],
    ['קווי בלבד', 'חנות א', '03-6001111', '', 'אופנה', ''],
    ['נייד בשני', 'חנות ב', '03-6002222', '+972 54-3330001', 'אופנה', 'b@example.com'],
    ['שני מספרים', 'חנות ג', '050-3330002\n052-3330003', '', 'אופנה', 'c1@example.com\nc2@example.com'],
    ['', 'חנות בלי שם', '054-3330004', '', 'אופנה', 'shop@gamail.com'],
    ['נייד שבור', 'חנות ה', '+972 054646848', '', 'אופנה', ''],
    ['בלי טלפון', 'חנות ו', '', '', 'אופנה', 'f@example.com'],
    ['מייל שבור', '', '058-3330005', '', ' אופנה ', 'not-an-email']]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'לקוחות אופנה'); return Array.from(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))); });
  await page.setInputFiles('#im-file', { name: 'fashion.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(fx) });
  await page.waitForSelector('.im-sum');   // Leah's format (שם, שם חברה, טלפון 1, טלפון 2, קטגוריה, מייל): straight to the check
  assert.match(await page.textContent('.im-sum'), /7\s*ייטענו\s*0\s*לא ייטענו/);
  assert.equal(await page.locator('.im-new').count(), 0);   // אופנה is already a category, נטען מאקסל already a source (the CSV above)
  const fi = Object.fromEntries((await page.$$eval('.im-table:not(.dups) tbody tr', rs => rs.map(r => [...r.cells].map(c => c.textContent.replace(/\s+/g, ' ').trim())))).map(r => [r[0], r.slice(1)]));
  assert.deepEqual(Object.keys(fi).map(Number).sort((a, b) => a - b), [2, 5, 6, 7, 8]);
  assert.deepEqual(fi[2].slice(0, 3), ['קווי בלבד', 'חסר', '03-6001111']);
  assert.match(fi[6][1], /^לא תקין\s*\+972 054646848$/);
  assert.deepEqual(fi[7].slice(1, 4), ['חסר', '—', 'f@example.com']);
  assert.match(fi[5][0], /^חסר\s*יישמר: חנות בלי שם$/); assert.match(fi[5][3], /^shop@gamail\.com\s*אולי shop@gmail\.com\?$/);
  assert.match(fi[8][3], /^לא תקין\s*not-an-email$/);
  assert.equal(await page.locator('.im-table tbody tr').count(), 5);   // only the rows with gaps (Galli): rows 3 and 4 are fine, not listed
  assert.ok(await noHScroll());
  await shot('im-4-fashion', true);
  ok('two phone columns: the first mobile wins; landline-only / broken / no phone still load, first, marked with the row number');
  await page.click('#im-load'); await page.waitForSelector('#im-list');
  const fr = (await calls()).filter(c => c.import).pop().import.rows;
  const by = (n) => fr.find(r => r.name === n);
  assert.deepEqual([by('נייד בשני').phone, by('נייד בשני').phone2], ['054-3330001', '03-6002222']);
  assert.deepEqual([by('שני מספרים').phone, by('שני מספרים').phone2, by('שני מספרים').email], ['050-3330002', '052-3330003', 'c1@example.com']);
  assert.deepEqual([by('חנות בלי שם').company, by('חנות בלי שם').email], ['חנות בלי שם', 'shop@gamail.com']);
  assert.deepEqual([by('קווי בלבד').phone, by('קווי בלבד').phone2], ['', '03-6001111']);
  assert.deepEqual([by('נייד שבור').phone, by('נייד שבור').phone2], ['', '']);
  assert.equal(by('מייל שבור').email, ''); assert.ok(fr.every(r => r.type === 'lead' && r.src === 'נטען מאקסל'));
  assert.equal(await page.evaluate(() => PL_TEST_DB._db.options.filter(o => o.list_key === 'category' && o.value === 'אופנה').length), 1);
  ok('loaded as מתעניינים: mobile + other number, first email, company as the name, a typo flagged (not changed), the existing "אופנה" reused (also with spaces)');
  await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForSelector('#im-drop');
  await page.setInputFiles('#im-file', { name: 'fashion.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(fx) });
  await page.waitForSelector('.im-sum');
  assert.match(await page.textContent('.im-sum'), /7\s*שורות בקובץ\s*0\s*ייטענו\s*7\s*לא ייטענו/);
  assert.deepEqual(await page.$$eval('.im-table.dups tbody tr', rs => rs.map(r => r.cells[0].textContent)), ['2', '3', '4', '5', '6', '7', '8']);
  ok('the same file again: all 7 are recognised (with and without a mobile), nothing loads twice');

  // ── import: a file like Leah's logistics one (029): a row-number column, the category as the title, two notes columns ──
  await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForSelector('#im-drop');
  const lx = await page.evaluate(() => { const ws = XLSX.utils.aoa_to_sheet([['מס׳ במקור', 'שם', 'שם חברה', 'טלפון 1', 'טלפון 2', 'לוגיסטיקה', 'מייל', '  a', 'פרטים לאימות'],
    [1, 'אגי', 'כפיר', '052-4440001', '', 'לוגיסטיקה', '', 'מחסן / אריזה, כ־5,000 מ״ר', ''],
    [2, 'ברק / יניב', 'מילניום', '053-4440002', '054-4440003', 'לוגיסטיקה', '', 'שינוע ואחסנה', 'טלפון 1 לברק, טלפון 2 ליניב.'],
    [3, 'יריב', 'אוטו', 'לא מחובר', '', 'לוגיסטיקה', '', '', '']]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'לוגיסטיקה'); return Array.from(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))); });
  await page.setInputFiles('#im-file', { name: 'logistics.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(lx) });
  await page.waitForSelector('[data-map]');   // two titles are unknown: the matching screen
  const guessed = await page.$$eval('[data-map]', ss => ss.map(s => s.value));
  assert.deepEqual(guessed, ['', 'name', 'company', 'phone', 'phone2', '', 'email', '', 'notes'], 'מס׳ במקור is no source; פרטים לאימות → הערות');
  await page.selectOption('[data-map="5"]', 'cat'); await page.selectOption('[data-map="7"]', 'notes');
  assert.deepEqual(await page.$$eval('[data-map]', ss => ss.map(s => s.value)).then(v => [v[7], v[8]]), ['notes', 'notes'], 'two columns can both go to הערות');
  await shot('im-5-notes-map', true);
  await page.click('#im-next'); await page.waitForSelector('.im-sum');
  assert.match(await page.textContent('.content'), /מה שבעמודות "a", "פרטים לאימות" ייכנס להערות של כל לקוח/);
  await page.click('#im-load'); await page.waitForSelector('#im-list');
  const lr = (await calls()).filter(c => c.import).pop().import.rows, lb = (n) => lr.find(r => r.name === n);
  assert.equal(lb('אגי').notes, 'מחסן / אריזה, כ־5,000 מ״ר');   // a title like "a" says nothing: the text alone
  assert.equal(lb('ברק / יניב').notes, 'שינוע ואחסנה\nפרטים לאימות: טלפון 1 לברק, טלפון 2 ליניב.');
  assert.equal(lb('יריב').notes, '');
  assert.ok(lr.every(r => r.cat === 'לוגיסטיקה'));
  const saved = await page.evaluate(() => PL_TEST_DB._db.lead.find(d => d.contact_id === PL_TEST_DB._db.contacts.find(c => c.name === 'ברק / יניב').id).notes);
  assert.match(saved, /שינוע ואחסנה/);
  ok('notes columns (029): "מס׳ במקור" is not taken as a source, two columns can go to הערות, each client gets them in its notes');

  // a bad file
  await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForSelector('#im-drop');
  await page.setInputFiles('#im-file', fileOf('ריק.csv', 'שם,טלפון\r\n'));
  await waitToast(/אין שורות של לקוחות/);
  ok('an empty file: a clear message');
  assert.ok(await noHScroll());

  // ── 023 not run: no button, no settings sections, the rest works ──
  await page.evaluate(() => sessionStorage.setItem('qa-no-bc', '1'));
  await page.goto(BASE + '?fresh=1#/m/lead'); await page.waitForSelector('.main .content');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('a.bc-send').count(), 0);
  await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForTimeout(500);
  assert.equal(await page.locator('#import-sec, #mail-sec').count(), 0);
  await page.evaluate(() => { location.hash = '#/send'; }); await page.waitForTimeout(400);
  assert.ok(!/#\/send/.test(page.url()) || await page.locator('.bc-rows').count() === 0);
  ok('before SQL 023: no button, no settings sections, #/send does not open');

  assert.deepEqual(errors, []);
  ok('no console errors');
  console.log(`\nall ${pass} checks passed`);
} catch (e) {
  console.error('\nFAILED:', e.message); await page.screenshot({ path: fileURLToPath(new URL('./screens/_fail-broadcast.png', import.meta.url)) }).catch(() => {});
  console.error('errors:', errors); process.exitCode = 1;
} finally { await browser.close(); server.close(); }
