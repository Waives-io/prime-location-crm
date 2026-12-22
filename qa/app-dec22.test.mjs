// Headless QA of Leah's round of 2026-12-22: "היום" in three columns on a wide window, "העברה לבעלים" / "למתעניינים",
// deleting drafts, "להסרה השב 1" and clients who get no broadcasts. Needs 030 (without it, the actions are hidden).
// Usage: node app-dec22.test.mjs [--shots]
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
const SHOTS = process.argv.includes('--shots');
await ctx.addInitScript(() => {
  const db = PL_TEST_DB._db; Object.assign(db.todaySettings, { lead: 2, owner: 2 });   // everyone is due today
  const cat = db.options.find(o => o.list_key === 'category').id;
  const add = (n, m, x = {}, c = {}) => { const cid = `44444444-0000-4000-8000-0000000000${n}`, did = `55555555-0000-4000-8000-0000000000${n}`;
    db.contacts.push({ id: cid, phone: `053-33300${n}`, name: `טיוטה ${n}`, entity_type: 'private', created_at: '2026-01-05T08:00:00Z', ...c });
    db[m].push({ id: did, contact_id: cid, is_draft: true, category_ids: [cat], notes: `הערה ${n}`, status: 'active', closed_at: null, custom: {}, created_at: '2026-01-05T08:00:00Z', lead_date: '2026-01-05', ...x }); return [cid, did]; };
  add(10, 'lead'); add(11, 'lead', {}, { phone: null }); add(12, 'lead'); const [c13, d13] = add(13, 'lead'); add(14, 'owner');
  db.signing.push({ id: 'aaaaaaaa-0000-4000-8000-000000000001', token: 't'.repeat(43), agreement_no: 1, kind: 'client_order', status: 'signed', contact_id: c13, lead_deal_id: d13, owner_deal_id: db.owner[0].id,
    sent_at: '2026-01-05T08:00:00Z', signed_at: '2026-01-05T09:00:00Z', expires_at: '2026-02-05T08:00:00Z', teaser_snapshot: {} });
  db.contactCalls.push({ id: '66666666-0000-4000-8000-000000000001', contact_id: db.lead[0].contact_id, deal_module: 'lead', deal_id: db.lead[0].id, at: '2026-08-01', created_at: '2026-08-01T08:00:00Z', type: 'שיחה', text: 'דיברנו', fu_date: null, fu_closed_at: null });
});
const page = await ctx.newPage();
{ const d = new Date(); while ([5, 6].includes(d.getDay())) d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); await page.clock.setFixedTime(d); }
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const shot = async (n, full = false) => { if (SHOTS) await page.screenshot({ path: fileURLToPath(new URL(`./screens/d22-${n}.png`, import.meta.url)), fullPage: full }); };
const noX = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const toastIs = (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#toast.show')?.textContent || ''), re.source);
const undo = () => page.click('#toast .toast-act');
const calls = (k) => page.evaluate((k) => PL_TEST_DB.calls.filter(c => c[k]).map(c => c[k]), k);
const menu = async (label) => { await page.click('#card-menu'); await page.click(`.pop button:has-text("${label}")`); };
const D = (n) => `55555555-0000-4000-8000-0000000000${n}`;
const open = async (h) => { await page.evaluate((h) => { location.hash = h; }, h); await page.waitForFunction((h) => location.hash === h, h); };
const nums = () => page.$$eval('.td-colh', hs => hs.map(h => h.textContent.replace(/\s+/g, ' ').trim()));

try {
  await page.goto(BASE);
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.td-tabs');
  assert.equal(await page.locator('.td-cols').count(), 0); ok('phone: "היום" keeps its tabs');

  // ── "היום" on a wide window ──
  await page.setViewportSize({ width: 1366, height: 800 }); await page.waitForSelector('.td-cols');
  assert.equal(await page.locator('.td-tabs').count(), 0);
  assert.match((await nums()).join('|'), /^משימות \(\d+\).*\|ליצירת קשר \(\d+\)\s?בוצע\|פגישות \(\d+\)$/);
  await page.evaluate(async () => { await DB.callSave({ contact_id: S.data.owner.find(d => !d.is_draft).contact_id, type: 'שיחה', text: 'x', fu_date: todayISO(), fu_what: 'לחזור' }); await reload(); render(); });
  await page.waitForSelector('.td-col:nth-child(1) .td-row');
  const c0 = await page.locator('.td-col:nth-child(2) .td-row').count(); if (!c0) await page.click('[data-fold=w2]');
  await page.waitForSelector('.td-col:nth-child(2) .td-row');
  await page.locator('.td-col:nth-child(1) [data-sel]').first().click(); await page.locator('.td-col:nth-child(2) [data-sel]').first().click();
  assert.deepEqual(await page.$$eval('.td-bulk', bs => bs.map(b => b.textContent)), ['בוצע (1)', 'בוצע (1)'], 'each column counts its own ticks');
  await shot('today-1366'); assert.ok(await noX());
  await page.click('.td-col:nth-child(2) .td-bulk'); await toastIs(/✓/);
  await page.waitForFunction(() => [...document.querySelectorAll('.td-bulk')].map(b => b.textContent).join() === 'בוצע (1),בוצע' || document.querySelectorAll('.td-bulk').length === 1);
  assert.equal(await page.locator('.td-col:nth-child(1) [data-sel]:checked').count(), 1, 'the other column keeps its tick');
  assert.equal((await calls('todayDone')).length, 1);
  await undo(); await page.waitForFunction(() => true);
  await page.setViewportSize({ width: 1100, height: 760 }); await page.waitForSelector('.td-cols'); assert.ok(await noX()); await shot('today-1100');
  await page.click('[data-day="-1"]'); await page.waitForSelector('.td-chip-today'); assert.equal(await page.locator('.td-cols').count(), 0); await page.click('.td-chip-today');
  await page.waitForSelector('.td-cols');
  await page.setViewportSize({ width: 1099, height: 760 }); await page.waitForSelector('.td-tabs');
  await page.setViewportSize({ width: 375, height: 812 });
  ok('wide: three columns with their counts; "בוצע (n)" closes only its own column; under 1100px back to tabs');

  // ── move: a draft lead → owner, with nothing filled ──
  await open('#/m/lead'); await page.waitForSelector('#rows'); await open(`#/m/lead/${D(10)}`); await page.waitForSelector('.card-head');
  await page.click('#card-menu'); assert.equal((await page.textContent('.pop li:first-child')).trim(), 'העברה לבעלים'); await shot('menu'); await page.click('.pop li:first-child button');
  await page.waitForSelector('#mv-form'); assert.match(await page.textContent('#mv-form'), /הערות: הערה 10[\s\S]*השיחות והפגישות נשארות[\s\S]*הטיוטה תרד מרשימת המתעניינים/);
  await shot('move'); await page.click('#mv-go'); await toastIs(/טיוטה 10: הועבר לבעלים/);
  let mv = (await calls('move'))[0]; assert.deepEqual([mv.module, mv.deal_id, mv.kind, mv.address], ['lead', D(10), null, null]);
  await page.waitForFunction((h) => location.hash === h, `#/m/owner/${mv.new_id}`); assert.match(await page.textContent('.card-head'), /טיוטה 10[\s\S]*טיוטה/);
  assert.equal(await page.evaluate((i) => !!findDeal('lead', i), D(10)), false, 'a moved draft is not on its old list');
  assert.equal(await page.getAttribute('.topbar a.back', 'href'), '#/m/owner');
  await undo(); await page.waitForFunction((h) => location.hash === h && document.querySelector('.card-head'), `#/m/lead/${D(10)}`); await toastIs(/ההעברה בוטלה/);
  assert.equal(await page.evaluate((i) => !!findDeal('owner', i), mv.new_id), false);
  ok('a draft moves to the owners with its notes, leaves the leads, and "ביטול" brings it back');

  // a full card: both kinds + address → a regular owner; the old card is archived and says where it went
  const L0 = await page.evaluate(() => S.data.lead.find(d => !d.is_draft && d.status === 'active').id);
  await open(`#/m/lead/${L0}`); await page.waitForFunction(() => !/טיוטה 10/.test(document.querySelector('.card-head h2').textContent)); await menu('העברה לבעלים');
  await page.click('[data-k=sale]'); await page.click('[data-k=rent]'); await page.fill('#mv-txt', 'הרצל 1, אשדוד'); await page.click('#mv-go'); await toastIs(/הועבר לבעלים/);
  mv = (await calls('move'))[1]; assert.deepEqual([mv.kind, mv.address], ['both', 'הרצל 1, אשדוד']);
  await page.waitForFunction((h) => location.hash === h && !document.querySelector('.card-head .chip.draft'), `#/m/owner/${mv.new_id}`);
  await page.evaluate((h) => { location.hash = h; }, `#/m/lead/${L0}`); await page.waitForSelector('.bc-note'); assert.match(await page.textContent('.content'), /הועבר לבעלים היום[\s\S]*לכרטיס החדש/); await shot('moved-old');
  assert.equal(await page.evaluate((i) => PL_TEST_DB._db.contactCalls.find(c => c.deal_id === i)?.deal_module, mv.new_id), 'owner');
  await page.click('.bc-note a'); await page.waitForFunction((h) => location.hash === h, `#/m/owner/${mv.new_id}`);
  await menu('העברה למתעניינים'); await page.fill('#mv-txt', 'מחסן 500'); await page.click('#mv-go'); await page.waitForFunction(() => location.hash.startsWith('#/m/lead/'));
  mv = (await calls('move'))[2]; assert.deepEqual([mv.module, mv.looking], ['owner', 'מחסן 500']);
  ok('a full card: מכירה + השכרה and an address → a regular owner, the old card says "הועבר לבעלים היום"; and an owner → מתעניינים');

  // ── deleting drafts ──
  await open('#/m/lead'); await page.click('#st-btn'); await page.waitForSelector('[data-del]');
  assert.equal(await page.isDisabled(`[data-del="${D(13)}"]`), true); assert.match(await page.textContent(`[data-id="${D(13)}"]`), /יש הסכם חתימה, אי אפשר למחוק/);
  assert.equal(await page.isDisabled('#del-go'), true); assert.ok(await noX());
  await page.click(`[data-del="${D(10)}"]`); assert.match(await page.textContent('#del-go'), /מחיקה \(1\)/);
  await page.click('#del-all'); assert.match(await page.textContent('#del-go'), /מחיקה \(3\)/); await shot('drafts'); await page.click('#del-all'); assert.equal(await page.isDisabled('#del-go'), true);
  await page.click(`[data-del="${D(10)}"]`); await page.click(`[data-del="${D(11)}"]`); await page.click('#del-go'); await page.waitForSelector('#dd-go');
  assert.match(await page.textContent('#dlg'), /למחוק 2 טיוטות\?[\s\S]*טיוטה 1[01], טיוטה 1[01][\s\S]*אי אפשר לשחזר/); await shot('delete');
  await page.click('#dd-x'); assert.equal((await calls('deleteDrafts')).length, 0); await page.click('#del-go'); await page.click('#dd-go'); await toastIs(/2 טיוטות נמחקו/);
  const del = (await calls('deleteDrafts'))[0]; assert.deepEqual([del.lead.sort(), del.owner], [[D(10), D(11)], []]);
  assert.equal(await page.evaluate(() => PL_TEST_DB._db.contacts.filter(c => /טיוטה 1[01]/.test(c.name)).length), 0);
  await page.click('#st-btn'); assert.equal(await page.locator('[data-del]').count(), 0, 'ticks only in the drafts view');
  ok('drafts: tick, "סימון הכול", a confirm with the names, only the ticked ones go; one with an agreement cannot be ticked');

  // ── no broadcasts ──
  await open(`#/m/lead/${D(12)}`); await page.waitForSelector('.card-head'); await menu('לא לשלוח תפוצה'); await toastIs(/לא תישלח יותר תפוצה/); await page.waitForSelector('.card-head .chip.noout');
  await undo(); await toastIs(/בוטל/); assert.equal(await page.locator('.card-head .chip.noout').count(), 0);
  await menu('לא לשלוח תפוצה'); await page.waitForSelector('.card-head .chip.noout'); await shot('card-out');
  await open('#/m/lead'); await page.waitForSelector(`[data-id="${D(12)}"]`); assert.match(await page.textContent(`[data-id="${D(12)}"]`), /בלי תפוצה/);
  await page.click('a.bc-send'); await page.waitForSelector('.bc-rows'); assert.match(await page.textContent('.bc-note'), /לקוח אחד ביקש הסרה ולא יקבל/); assert.doesNotMatch(await page.textContent('.bc-rows'), /טיוטה 12/); await shot('bc-1', true);
  await page.click('#bc-next'); await page.waitForSelector('#bc-txt'); assert.match(await page.textContent('.bc-note'), /נוסף לבד[\s\S]*להסרה השב 1/);
  await page.fill('#bc-txt', 'שלום {שם}'); assert.match(await page.textContent('#bc-pv'), /^שלום [^\n]+\n\nלהסרה השב 1$/); await shot('bc-2', true);
  await page.click('[data-ch=mail]'); await page.waitForSelector('#bc-subj'); assert.doesNotMatch(await page.textContent('.content'), /להסרה השב 1/, 'a mail has its own unsubscribe link'); await page.click('.bc-ch [data-ch=wa]');
  await page.click('#bc-send'); await page.waitForSelector('.bc-wacard'); assert.match(decodeURIComponent(await page.getAttribute('#wa-open', 'href')), /\n\nלהסרה השב 1$/);
  // someone waiting in the open queue asks to be removed: skipped
  const wait = await page.evaluate(() => { const w = BC.wa; return w.list[w.i].id; }); await page.evaluate((i) => bcToggleOut(contactById(i), true), wait); await toastIs(/לא תישלח/);
  assert.equal(await page.evaluate((i) => BC.wa.st[BC.wa.list.findIndex(c => c.id === i)], wait), 'skip'); assert.match(await page.textContent('.bc-st'), /ביקש\/ה הסרה/);
  // … also when it was saved on another device: the next reload skips them
  await page.evaluate(async () => { const w = BC.wa; w.list.forEach((c, i) => { if (!w.st[i]) window.__o = c.id; }); PL_TEST_DB._db.contacts.find(c => c.id === __o).bc_optout_at = 'x'; await reload(); render(); });
  assert.equal(await page.evaluate(() => BC.wa.st[BC.wa.list.findIndex(c => c.id === __o)]), 'skip'); await page.evaluate(async () => { PL_TEST_DB._db.contacts.find(c => c.id === __o).bc_optout_at = null; await reload(); });
  await page.click('#wa-fin'); await page.evaluate(() => { BC = BC_FRESH(); go('#/send'); render(); });
  await page.waitForSelector('#bc-outs'); await page.click('#bc-outs'); assert.equal(await page.locator('#dlg [data-in]').count(), 2); await shot('outs'); await page.locator('#dlg li:has-text("טיוטה 12") [data-in]').click(); await toastIs(/חזרה לתפוצה/);
  assert.match(await page.textContent('.bc-rows'), /טיוטה 12/);
  assert.deepEqual(await page.evaluate(() => [bcWaBody('א\n\nלהסרה השב 1'), bcWaBody(' ב ')]), ['א\n\nלהסרה השב 1', 'ב\n\nלהסרה השב 1']);
  ok('"לא לשלוח תפוצה": chip, undo, left out of the list, "מי?" brings back; "להסרה השב 1" ends every WhatsApp message, once');

  // ── before 030 runs ──
  await page.evaluate(async () => { window.PL_TEST_NO_030 = true; PL_TEST_DB._db.contacts.forEach(c => { delete c.bc_optout_at; }); await reload(); go('#/m/lead'); render(); });
  await open(`#/m/lead/${D(12)}`); await page.waitForSelector('.card-head'); await page.click('#card-menu'); assert.doesNotMatch(await page.textContent('.pop'), /העברה|תפוצה/); await page.keyboard.press('Escape');
  await open('#/m/lead'); await page.click('#st-btn'); await page.waitForSelector('.deal-row.draft'); assert.equal(await page.locator('[data-del], #del-go').count(), 0);
  ok('without 030 the new actions are hidden and the rest works');

  assert.deepEqual(errors, []); ok('no console errors');
  console.log(`\nRound 2026-12-22 app tests passed: ${pass}`);
} catch (e) { console.error('\n✗ FAILED:', e.message); console.error('errors:', errors); process.exitCode = 1; await shot('failed'); }
finally { await browser.close(); server.close(); }
