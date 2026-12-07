// Headless QA of Leah's round of 2026-12-07 (027) at phone size (375px): search in "שליחה לרשימה", the emoji button,
// "נדחו" keeps a rejected match N days (setting in הגדרות), one "אחר" in "לא מתאים", and no jump to the top.
// Usage: node app-dec7.test.mjs
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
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
// a longer list for the search: 14 more leads with an email
await ctx.addInitScript(() => {
  const db = PL_TEST_DB._db;
  for (let i = 0; i < 14; i++) {
    const cid = `22222222-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`;
    db.contacts.push({ id: cid, phone: `053-11100${String(i).padStart(2, '0')}`, name: i === 9 ? 'רונית שמש' : `לקוח בדיקה ${i}`, entity_type: 'private', email: `c${i}@example.com`, created_at: new Date().toISOString() });
    db.lead.push({ id: `22222222-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, contact_id: cid, lead_date: '2026-11-01', status: 'active', closed_at: null, custom: {}, created_at: '2026-11-01T08:00:00Z' });
  }
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const go = async (hash, sel) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForSelector(sel); };
const scrollY = () => page.evaluate(() => Math.round(scrollY));

try {
  await page.goto(BASE + '#/m/lead');
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('a.bc-send');

  // ── search in "שליחה לרשימה" ──
  await page.click('a.bc-send'); await page.waitForSelector('#bc-q');
  assert.equal(await page.locator('.bc-q svg circle').count(), 1, 'a magnifier icon');
  const all = await page.locator('.bc-rows li').count();
  await page.locator('#bc-q').pressSequentially('רונ');
  await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 1);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'bc-q', 'the cursor stays in the search box');
  assert.match(await page.textContent('.bc-sel b'), new RegExp(`נבחרו ${all} מתוך ${all} · מוצגים 1`));
  assert.equal((await page.textContent('#bc-all')).trim(), 'ניקוי המוצגים');
  await page.click('#bc-all');
  assert.match(await page.textContent('.bc-sel b'), new RegExp(`נבחרו ${all - 1} מתוך ${all}`), 'only the one shown was cleared');
  await page.fill('#bc-q', '0531110003');
  await page.waitForFunction(() => document.querySelectorAll('.bc-rows li').length === 1 && /לקוח בדיקה 3/.test(document.querySelector('.bc-rows').textContent));
  await page.fill('#bc-q', 'c5@exa');
  await page.waitForFunction(() => /לקוח בדיקה 5/.test(document.querySelector('.bc-rows').textContent));
  await page.fill('#bc-q', 'אין כזה');
  await page.waitForFunction(() => /אין ברשימה לקוח/.test(document.querySelector('.bc-rows').textContent));
  await page.fill('#bc-q', '');
  await page.waitForFunction((n) => document.querySelectorAll('.bc-rows li').length === n, all);
  ok('search: by name, phone or email; "מוצגים N"; "ניקוי המוצגים" clears only what is shown; the cursor stays');

  // ticking far down the list never moves the screen
  const lastBox = page.locator('.bc-rows li').last().locator('input[type=checkbox]');
  await lastBox.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' })); await page.waitForTimeout(150);
  const y0 = await scrollY(); assert.ok(y0 > 0, 'scrolled down');
  await lastBox.click(); await page.waitForTimeout(250);
  assert.ok(Math.abs(await scrollY() - y0) <= 2, `no jump (${y0} → ${await scrollY()})`);
  ok('ticking a row at the bottom keeps the screen where it is');

  // ── the emoji button ──
  await page.click('#bc-next'); await page.waitForSelector('#bc-txt');
  assert.equal(await page.isVisible('#bc-emo'), false);
  await page.fill('#bc-txt', 'חג שמח ');
  await page.click('#bc-emo-btn'); await page.waitForSelector('#bc-emo:not([hidden])');
  assert.ok(await page.locator('#bc-emo .btn').count() >= 20);
  const yE = await scrollY();
  await page.click('#bc-emo [data-ins="🌼"]');
  assert.equal(await page.inputValue('#bc-txt'), 'חג שמח 🌼');
  assert.ok(Math.abs(await scrollY() - yE) <= 2, 'no jump on an emoji');
  assert.match(await page.textContent('#bc-pv'), /חג שמח 🌼/, 'shown in the preview');
  await page.click('[data-ch="mail"]'); await page.waitForSelector('#bc-subj');
  await page.click('#bc-subj'); await page.click('#bc-emo-btn'); await page.click('#bc-emo [data-ins="🎉"]');
  assert.equal(await page.inputValue('#bc-subj'), '🎉', 'the emoji goes where the cursor was: the subject');
  await page.click('#bc-subj'); await page.click('.bc-ins button:has-text("+ חתימה")');
  assert.equal(await page.inputValue('#bc-subj'), '🎉', 'the signature never goes into the subject');
  ok('emoji: one button opens a grid, a tap adds it at the cursor (message or subject), no jump');

  // ── "לא מתאים": one "אחר" ──
  await go('#/matches', '#m-rows .match-row');
  await page.click('#m-rows [data-a=dismiss]'); await page.waitForSelector('.dismiss');
  const opts = (await page.locator('.dismiss button').allInnerTexts()).map(s => s.trim());
  assert.equal(opts.filter(s => s === 'אחר').length, 1); assert.ok(!opts.some(s => /בלי סיבה/.test(s)), String(opts));
  await page.click('.dismiss [data-r="אחר"]'); await page.waitForFunction(() => !document.querySelector('#m-rows .match-row'));
  ok('"לא מתאים": the reasons with one "אחר" and ביטול');

  // ── "נדחו": only the last N days (default 60) ──
  await page.click('input[name=mtab][value=dismissed] + span'); await page.waitForSelector('#m-rows [data-a=restore]');
  const age = (days) => page.evaluate((d) => { S.data.dismissals[0].created_at = new Date(Date.now() - d * 864e5).toISOString(); render(); }, days);
  await age(59); await page.waitForSelector('#m-rows [data-a=restore]');
  await age(61); await page.waitForSelector('#m-rows .state');
  await page.click('input[name=mtab][value=open] + span'); await page.waitForSelector('#m-rows .state');
  ok('"נדחו": a rejection older than 60 days leaves the list and does not come back as a suggestion');

  // ── settings: the number of days ──
  await go('#/settings', '#ms-dis');
  assert.equal(await page.inputValue('#ms-dis'), '60');
  assert.match(await page.textContent('.ms-below'), /מתחת ל־50: לא מוצג כהתאמה/);
  await page.fill('#ms-dis', '0'); assert.equal(await page.isVisible('#dis-err'), true); assert.equal(await page.isDisabled('#ms-save'), true);
  await page.fill('#ms-dis', '90'); assert.equal(await page.isVisible('#dis-err'), false);
  await page.click('#ms-save');
  await page.waitForFunction(() => PL_TEST_DB.calls.some(c => c.matchSettings?.dismiss_days === 90));
  await go('#/matches', '#m-rows');
  await page.click('input[name=mtab][value=dismissed] + span'); await page.waitForSelector('#m-rows [data-a=restore]');
  ok('settings: "כמה ימים להשאיר ב\'נדחו\'" (1–365), saved; 90 brings the 61-day rejection back into "נדחו"');

  assert.deepEqual(errors, []); ok('no console errors');
  console.log(`\nRound 2026-12-07 app tests passed: ${pass}`);
} catch (e) { console.error('\n✗ FAILED:', e.message); console.error('errors:', errors); process.exitCode = 1; }
finally { await browser.close(); server.close(); }
