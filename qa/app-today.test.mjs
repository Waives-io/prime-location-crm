// Headless QA of "היום" (019): rows, ✓ + undo, "אחר כך", day navigation, return prompt after a call, the card's
// "תקשורת" tab (summary, follow-up, edit, delete + undo), the bottom bar, reminder settings, and the old
// home screen while 019 is not run. Phone size (390px). Usage: node app-today.test.mjs [--shots]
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
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', hasTouch: true });
// the screen moves Friday / Saturday tasks to Sunday: run on a weekday (starts the next Tuesday, 10:00 Israel time, and keeps running) so the test does not depend on the day it runs
{ const d = new Date(); d.setUTCDate(d.getUTCDate() + ((9 - d.getUTCDay()) % 7 || 7)); d.setUTCHours(8, 0, 0, 0); await ctx.clock.install({ time: d }); }
await ctx.addInitScript(() => { window.PL_APP = { govmapToken: '', features: { signing: true } }; });
await ctx.addInitScript({ path: fileURLToPath(new URL('./local-db.js', import.meta.url)) });
// seed: a late follow-up (יוסי), Mirav's birthday today, a deadline in 7 days, an exclusivity ending in 10 days
await ctx.addInitScript(() => {
  const db = PL_TEST_DB._db, iso = (n) => { const d = new Date(Date.now() + n * 864e5); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const [yossi, mirav] = db.contacts, t = new Date();
  db.contactCalls.push({ id: 'aaaaaaaa-0000-4000-8000-000000000001', contact_id: yossi.id, deal_module: 'lead', deal_id: db.lead[0].id, at: iso(-6), type: 'שיחה',
    text: 'ביקש מחיר מעודכן', fu_date: iso(-2), fu_what: 'לשלוח מחיר על המחסן', fu_closed_at: null, created_at: new Date(Date.now() - 6 * 864e5).toISOString() });
  Object.assign(mirav, { birth_day: t.getDate(), birth_month: t.getMonth() + 1 });
  db.lead[0].needed_by = iso(7);   // level 14 was done a week ago → back today at level 7 (yellow)
  db.marks.push({ key: `deadline:${db.lead[0].id}:${iso(7)}:14`, status: 'done', until: null, label: 'דדליין', contact_id: yossi.id, done_at: new Date(Date.now() - 7 * 864e5).toISOString() });
  const signed = new Date(); signed.setMonth(signed.getMonth() - 3); signed.setDate(signed.getDate() + 10);
  db.signing.push({ id: 'bbbbbbbb-0000-4000-8000-000000000001', token: 'tokx', agreement_no: 1, kind: 'owner_order', owner_deal_id: db.owner[0].id, contact_id: mirav.id,
    status: 'signed', sent_at: signed.toISOString(), signed_at: signed.toISOString(), expires_at: signed.toISOString() });
});
await ctx.route(/openstreetmap|tile/, r => r.fulfill({ status: 204, body: '' }));
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.route(/api\.whatsapp\.com|tel:/, r => r.fulfill({ status: 204, body: '' }));
await ctx.on('page', p => { if (p !== page) p.close(); });   // WhatsApp opens in a new tab: closed

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const shot = async (name, full = false) => { if (shots) { await mkdir(SHOTS, { recursive: true }); await page.waitForTimeout(300); await page.screenshot({ path: SHOTS + name + '.png', fullPage: full }); } };
const rowsText = () => page.$$eval('.td-row', ls => ls.map(l => l.querySelector('.td-who').textContent + ' | ' + l.querySelector('.td-why').textContent.trim()));
const fold = (k) => page.$eval(`[data-fold="${k}"]`, b => b.textContent.trim());
const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const toastAct = (label) => page.click(`#toast .toast-act:text-is("${label}")`);
const waitToast = (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#toast.show')?.textContent || ''), re.source);

try {
  await page.goto(BASE);
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.td-body');
  assert.equal(await page.textContent('.topbar h1'), 'למי לפנות היום');
  const rows = await rowsText();
  assert.match(rows[0], /^יוסי אברהם \| באיחור/, 'the late follow-up is first'); assert.match(rows[0], /לשלוח מחיר על המחסן/);
  assert.ok(rows.some(r => /מירב כהן \| יום הולדת/.test(r)), 'birthday');
  assert.ok(rows.some(r => /יוסי אברהם \| דדליין/.test(r)), 'deadline');
  assert.ok(rows.some(r => /מירב כהן \|.*בלעדיות/.test(r)), 'exclusivity');
  assert.ok(!rows.some(r => /יוסי אברהם \| בלי קשר/.test(r)), 'no "no contact" for someone with an open follow-up');
  assert.equal(await page.$eval('.td-row:has(.td-tag:text-is("דדליין")) .td-when', e => e.className.includes(' y')), true, '7 days left = yellow');
  assert.match(await fold('todo'), /^לביצוע היום \(\d+\)$/);
  assert.ok(await noHScroll());
  await shot('today-1');
  ok('היום: late follow-up first in red, birthday, deadline (yellow at 7 days), exclusivity; count next to the heading; no horizontal scroll');

  // ✓ + undo
  const n0 = (await rowsText()).length;
  assert.equal(await page.isDisabled('.td-bulk'), true, '"בוצע" is off until a row is ticked');
  await page.click('.td-row:first-child .tick');
  assert.equal(await page.textContent('.td-bulk'), 'בוצע (1)');
  await page.click('.td-bulk'); await waitToast(/✓ יוסי אברהם/);
  assert.equal((await rowsText()).length, n0 - 1);
  assert.match(await fold('done'), /^בוצע היום \(1\)$/);
  const saved = await page.evaluate(() => PL_TEST_DB.calls.filter(c => c.callSave).at(-1).callSave);
  assert.equal(saved.type, 'בוצע'); assert.equal(saved.closes_fu, true);
  assert.ok(await page.$('#toast .toast-act:text-is("+ פולואפ")'), '+ פולואפ offered on a contact row');
  await toastAct('ביטול');
  await page.waitForFunction((n) => document.querySelectorAll('.td-row').length === n, n0);
  assert.match((await rowsText())[0], /^יוסי אברהם \| באיחור/, 'back, still late');
  assert.equal(await page.$('[data-fold="done"]'), null);
  ok('✓ closes at once (a line in the call log, the follow-up closed), "בוצע היום (1)"; ביטול brings it back');

  // אחר כך → tomorrow
  await page.click('.td-row:has(.td-tag:text-is("יום הולדת")) [data-later]');
  assert.equal(await page.inputValue('#later-date'), await page.evaluate(() => Today.workday(Today.addDays(todayISO(), 1)))); await page.click('#later-form button[type=submit]'); await waitToast(/מירב כהן: יחזור ב־/);
  assert.ok(!(await rowsText()).some(r => /יום הולדת/.test(r)));
  await page.click('[data-day="1"]');
  assert.equal(await page.textContent('.topbar h1'), 'למי לפנות מחר');
  assert.ok((await rowsText()).some(r => /מירב כהן \| יום הולדת/.test(r)), 'shows tomorrow');
  await page.click('.td-chip-today');
  assert.equal(await page.textContent('.topbar h1'), 'למי לפנות היום');
  await page.click('[data-day="-1"]');
  assert.equal(await page.textContent('.topbar h1'), 'אתמול');
  assert.match(await fold('todo'), /^בוצעו \(0\)$/);
  await page.click('[data-day="1"]');
  ok('"אחר כך" → מחר: gone today, there tomorrow; ‹ › and "חזרה להיום"; yesterday shows what was done');

  // swipe: left-to-right = next day
  const box = await page.$eval('#td-body', e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 80 }; });
  await page.evaluate(({ x, y }) => {
    const el = document.querySelector('#td-body'), t = (cx) => [new Touch({ identifier: 1, target: el, clientX: cx, clientY: y })];
    el.dispatchEvent(new TouchEvent('touchstart', { touches: t(x - 100), bubbles: true }));
    el.dispatchEvent(new TouchEvent('touchend', { changedTouches: t(x + 100), bubbles: true }));
  }, box);
  assert.equal(await page.textContent('.topbar h1'), 'למי לפנות מחר');
  await page.click('.td-chip-today');
  ok('swipe left-to-right = next day');

  // 📞 → "חזרת מהשיחה?" → ✓ בוצע
  await page.click('.td-row:has(.td-tag:text-is("דדליין")) [data-ret="call"]');
  await page.waitForSelector('#callp:not([hidden])');
  assert.match(await page.textContent('#callp b'), /חזרת מהשיחה עם יוסי אברהם/);
  await page.click('#callp [data-r="done"]'); await waitToast(/✓ יוסי אברהם/);
  assert.ok(!(await rowsText()).some(r => /דדליין/.test(r)));
  assert.equal(await page.evaluate(() => PL_TEST_DB.calls.filter(c => c.callSave).at(-1).callSave.type), 'שיחה');
  assert.ok(await page.evaluate(() => PL_TEST_DB.calls.some(c => c.markSet && /^deadline:/.test(c.markSet.key))));
  ok('📞 then "חזרת מהשיחה עם…? ✓ בוצע": the deadline row closes, a call is logged');

  // card from "היום" → תקשורת; summary with a follow-up
  const scrollBefore = await page.evaluate(() => scrollY);
  await page.click('.td-row:first-child .td-who');
  await page.waitForSelector('.card-strip');
  assert.equal(await page.getAttribute('[data-ctab="comm"][role=tab]', 'aria-selected'), 'true', 'opens on תקשורת');
  assert.match(await page.textContent('.td-fu-open'), /לשלוח מחיר על המחסן/);
  await page.click('#sum-new');
  await page.check('#sum-fu'); await page.click('#sum-form button[type=submit]');
  assert.equal(await page.textContent('#sum-err'), 'בחרי מתי לחזור');
  assert.match(await page.textContent('#sum-form .hint'), /יסגור את הפולואפ הפתוח/);
  await page.fill('#sum-text', 'דיברנו, שולח מסמכים'); await page.fill('#sum-date', await page.evaluate(() => Today.addDays(todayISO(), 7))); await page.fill('#sum-what', 'לבדוק שהמסמכים הגיעו');
  await page.click('#sum-form button[type=submit]'); await waitToast(/נשמר. פולואפ עם יוסי/);
  assert.match(await page.textContent('.td-fu-open'), /לבדוק שהמסמכים הגיעו/, 'the new follow-up replaced the old one');
  assert.equal(await page.$$eval('.td-log li', l => l.length), 3, 'seeded call + the call after the deadline + this summary');
  await shot('today-card-comm');
  ok('card from היום opens on "תקשורת"; summary: date required only with "נדרש פולואפ", says which follow-up it closes; saved, the new follow-up shows');

  // edit + delete with confirm + undo
  await page.click('.td-log li:first-child [data-edit]');
  assert.equal(await page.inputValue('#sum-text'), 'דיברנו, שולח מסמכים');
  await page.fill('#sum-text', 'דיברנו, שולח מסמכים מחר'); await page.click('#sum-form button[type=submit]'); await waitToast(/הסיכום עודכן/);
  await page.click('.td-log li:first-child [data-del]');
  assert.match(await page.textContent('.td-confirm'), /למחוק את הסיכום/);
  await page.click('.td-confirm [data-no]'); assert.equal(await page.$('.td-confirm'), null);
  await page.click('.td-log li:first-child [data-del]'); await page.click('.td-confirm [data-yes]'); await waitToast(/הסיכום נמחק/);
  assert.equal(await page.$$eval('.td-log li', l => l.length), 2);
  await toastAct('ביטול'); await page.waitForFunction(() => document.querySelectorAll('.td-log li').length === 3);
  ok('edit keeps the text; delete asks inline (ביטול keeps it), then deletes; undo puts it back');

  await page.click('[data-ctab="info"]');
  assert.ok(await page.$('.dl'), 'פרטים shows the existing card');
  assert.match(await page.textContent('.dl'), /תדירות הקשר.*כל 30 יום/);
  await page.click('.topbar a.back'); await page.waitForSelector('.td-body');
  assert.equal(await page.evaluate(() => scrollY), scrollBefore);
  ok('פרטים = the existing card (+ "תדירות הקשר"); "חזרה" returns to היום');

  // bottom bar + "+ חדש" + lists
  const nav = await page.$$eval('.bottom-nav a', as => as.map(a => a.textContent.trim()));
  assert.deepEqual(nav, ['היום', 'יומן', 'התאמות', 'לקוחות', 'הגדרות']);
  const [xToday, xSet] = await page.$$eval('.bottom-nav .nav-today, .bottom-nav .nav-settings', as => as.map(a => a.getBoundingClientRect().x));
  assert.ok(xSet < xToday, '"הגדרות" is the leftmost');
  await page.click('.bottom-nav .nav-clients'); await page.waitForSelector('.list-bar');
  assert.equal(await page.textContent('.topbar h1'), 'לקוחות');
  assert.equal(await page.getAttribute('.list-bar [role=tab][href="#/m/lead"]', 'aria-selected'), 'true');
  await page.click('.list-bar [role=tab][href="#/m/owner"]'); await page.click('.add-btn:has-text("בעלים")'); await page.waitForSelector('form#deal-form, #save');
  await page.goto(BASE + '#/m/lead'); await page.waitForSelector('.list-bar');
  assert.match(await page.textContent('.deal-row .last-contact'), /קשר אחרון: היום|אין קשר עדיין/);
  await page.click('.deal-row a'); await page.waitForSelector('.card-strip');
  assert.equal(await page.getAttribute('[data-ctab="info"][role=tab]', 'aria-selected'), 'true', 'from the list: פרטים');
  assert.equal(await page.getAttribute('.bottom-nav .nav-clients', 'aria-current'), 'page');
  ok('bottom bar היום · התאמות · לקוחות · הגדרות; לקוחות with tabs, "+ בעלים" opens the form, "קשר אחרון"; from the list a card opens on פרטים');

  // הגדרות → תזכורות
  await page.click('.bottom-nav .nav-settings'); await page.waitForSelector('#reminders');
  await page.click('[data-rk="lead"] [data-d="1"]');
  assert.equal(await page.textContent('#rem-lead'), '31 יום');
  await page.click('[data-rk="lead"] [data-d="-1"]'); await page.click('[data-rk="lead"] [data-d="-1"]');
  assert.equal(await page.textContent('#rem-lead'), '29 יום');
  await page.mouse.move(5, 300); await page.evaluate(() => document.activeElement?.blur()); await page.waitForTimeout(250);   // no hover / focus shift on the buttons
  const st = await page.$eval('[data-rk="lead"]', el => { const [p, v, m] = el.children; const c = (e) => { const r = e.getBoundingClientRect(); return r.x + r.width / 2; };
    const t = v.querySelector('*') || v; return { mid: c(v), left: c(m), right: c(p) }; });
  assert.ok(Math.abs((st.right - st.mid) - (st.mid - st.left)) <= 1, 'value centred between + and −: ' + JSON.stringify(st));
  await page.fill('[data-lv="deadline"][data-i="1"]', '20');
  assert.equal(await page.isVisible('#rem-err'), true); assert.equal(await page.isDisabled('#ms-save'), true);
  await page.fill('[data-lv="deadline"][data-i="1"]', '10');
  await page.click('#ms-save'); await waitToast(/ההגדרות נשמרו/);
  assert.deepEqual(await page.evaluate(() => PL_TEST_DB.calls.filter(c => c.todaySettings).at(-1).todaySettings), { lead: 29, owner: 14, deadline: [14, 10, 3], excl: [14, 7, 3] });
  assert.ok(await noHScroll());
  await shot('today-settings');
  ok('הגדרות: steppers move 1 day, value centred; levels must go down (error + save off), then saved');

  // the reminders fail to load (bad signal) → still the new screen, a warning, no rows (not the old home, not a false "סיימת")
  await ctx.addInitScript(() => { try { if (sessionStorage.getItem('qa-today-fail')) window.PL_TEST_TODAY_FAIL = true; } catch {} });
  await page.evaluate(() => sessionStorage.setItem('qa-today-fail', '1'));
  await page.goto(BASE + '#/'); await page.reload(); await page.waitForSelector('.td-body');
  assert.equal(await page.locator('.hero-top').count(), 0, 'not the old home');
  assert.match(await page.locator('.td-partial').innerText(), /לא נטען/);
  assert.equal(await page.locator('.td-row').count(), 0); assert.equal(await page.locator('.td-empty').count(), 0, 'no "סיימת"');
  await page.evaluate(() => sessionStorage.removeItem('qa-today-fail'));
  ok('reminders did not load: the "היום" screen with a warning and no rows');

  // 019 not run yet → the old home buttons, nothing breaks
  await page.evaluate(() => { window.PL_TEST_NO_TODAY = true; });
  await page.goto(BASE + '#/m/lead'); await page.evaluate(() => { window.PL_TEST_NO_TODAY = true; });
  await page.reload(); await page.evaluate(() => { window.PL_TEST_NO_TODAY = true; });
  await ctx.addInitScript(() => { window.PL_TEST_NO_TODAY = true; });
  await page.goto(BASE + '#/'); await page.reload(); await page.waitForSelector('.hero-top');
  await page.goto(BASE + '#/m/lead'); await page.waitForSelector('.deal-row');
  assert.equal(await page.$('.card-tabs, .last-contact'), null);
  await page.click('.deal-row a'); await page.waitForSelector('.card-head');
  assert.equal(await page.$('.card-tabs'), null, 'no tabs without 019');
  ok('without 019: the old home screen, no tabs, no "קשר אחרון"');

  assert.deepEqual(errors, []);
  ok('no console errors');
} catch (e) {
  console.error(e); await page.screenshot({ path: SHOTS + 'today-fail.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close(); server.close();
  console.log(`\nToday app tests passed: ${pass}`);
}
