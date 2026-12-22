// Headless QA of Leah's round of 2026-12-17, stages 2 + 3 (SQL 028), at phone size (375px):
// a property for sale AND rent (two prices), its owner agreement with two fees, and ticking matches on a lead's card
// → "החתמת מתעניין על N נכסים": one document, one signature, never an address in the WhatsApp.
// Usage: node app-multisign.test.mjs [--shots]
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
const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
await ctx.addInitScript(() => { window.PL_APP = { govmapToken: '', features: { signing: true } }; });
await ctx.addInitScript({ path: fileURLToPath(new URL('./local-db.js', import.meta.url)) });
await ctx.route('https://api.whatsapp.com/**', r => r.fulfill({ contentType: 'text/html', body: '<p>wa</p>' }));
await ctx.route(/openstreetmap|komoot|tile/, r => r.fulfill({ status: 204, body: '' }));
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const shot = async (name, full = false) => { if (shots) { await mkdir(SHOTS, { recursive: true }); await page.waitForTimeout(300); await page.screenshot({ path: SHOTS + name + '.png', fullPage: full }); } };
const noX = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

try {
  await page.goto(BASE);
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.td-body');

  // ── 1. the property form: מכירה + השכרה, two prices ──
  const oid = await page.evaluate(() => PL_TEST_DB._db.owner.find(d => d.status === 'active').id);
  await page.goto(BASE + `#/m/owner/${oid}/edit`); await page.waitForSelector('#deal_kind');
  const tick = (v, on) => page.locator(`#deal_kind label:has(input[value=${v}])`).evaluate((l, on) => { if (l.querySelector('input').checked !== on) l.click(); }, on);
  await tick('sale', true); await tick('rent', true);
  assert.equal(await page.isVisible('[data-field=asking_price]'), true); assert.equal(await page.isVisible('[data-field=asking_rent]'), true);
  assert.equal((await page.textContent('[data-field=asking_price] > label')).trim(), 'מחיר מכירה');
  await page.fill('#asking_price', '2100000'); await page.fill('#asking_rent', '9500');
  if (shots) { await mkdir(SHOTS, { recursive: true }); await page.locator('.form-section:has(#deal_kind)').screenshot({ path: SHOTS + 'm01-form-both.png' }); }
  await tick('sale', false);
  assert.equal(await page.isVisible('[data-field=asking_price]'), false, 'rent only: one price, the monthly rent');
  await tick('sale', true);
  assert.ok(await noX());
  await page.click('#save'); await page.waitForFunction((id) => location.hash === `#/m/owner/${id}`, oid);
  const saved = await page.evaluate((id) => { const d = PL_TEST_DB._db.owner.find(x => x.id === id); return [d.deal_kind, d.asking_price, d.asking_rent]; }, oid);
  assert.deepEqual(saved, ['both', 2100000, 9500]);
  const card = await page.locator('.dl').innerText();
  assert.match(card, /מכירה \+ השכרה/); assert.match(card, /2,100,000/); assert.match(card, /9,500 לחודש/);
  ok('property form: מכירה and השכרה both ticked → two prices (מחיר מכירה + שכירות לחודש), saved as "both"; the card shows the two');
  // rent only again keeps one price, saved as before 028 (asking_price = the monthly rent)
  await page.goto(BASE + `#/m/owner/${oid}/edit`); await page.waitForSelector('#deal_kind');
  assert.equal(await page.inputValue('#asking_rent'), '9,500');
  await tick('sale', false); await page.click('#save'); await page.waitForFunction((id) => location.hash === `#/m/owner/${id}`, oid);
  assert.deepEqual(await page.evaluate((id) => { const d = PL_TEST_DB._db.owner.find(x => x.id === id); return [d.deal_kind, d.asking_price, d.asking_rent]; }, oid), ['rent', 9500, null]);
  await page.goto(BASE + `#/m/owner/${oid}/edit`); await page.waitForSelector('#deal_kind');
  await tick('sale', true); await page.fill('#asking_price', '2100000'); await page.click('#save'); await page.waitForFunction((id) => location.hash === `#/m/owner/${id}`, oid);
  ok('rent only: one field, saved as the asking price (as before); ticking sale again brings back two prices');

  // ── 2. the owner agreement on it: two framed blocks, two fees ──
  await page.click('[data-ctab=signs]'); await page.click('#send-owner'); await page.waitForSelector('#os-form');
  assert.deepEqual((await page.locator('.os-kb legend').allInnerTexts()).map(s => s.trim()), ['מכירה', 'השכרה']);
  await page.fill('#os_fee', '2'); await page.fill('#os_rfee', '13'); await page.click('#os-send');
  assert.match(await page.textContent('#os_rfee-err'), /עד 12 חודשי שכירות/);
  await page.fill('#os_rfee', '1');
  assert.equal(await page.textContent('#os_rfee-err'), '', 'the error clears as soon as it is fixed');
  const line = await page.innerText('#os-line');
  assert.match(line, /במכירה: סך של 2% מהמחיר הכולל של הנכס/); assert.match(line, /בהשכרה: סך של חודש שכירות אחד/);
  await page.click('[data-excl="0"]');
  await shot('m02-owner-both', true);
  const [pop] = await Promise.all([page.waitForEvent('popup'), page.click('#os-send')]); await pop.waitForURL(/api\.whatsapp\.com/); await pop.close();
  const oc = await page.evaluate(() => PL_TEST_DB.calls.filter(c => c.signing).at(-1).signing);
  assert.deepEqual([oc.fee_sale, oc.fee_rent, oc.rent_price, oc.price, 'fee_value' in oc], [2, 1, 9500, 2100000, false]);
  await page.waitForSelector('.sg-row');
  assert.match(await page.locator('.sg-row').first().innerText(), /במכירה 2 %.*בהשכרה חודש שכירות אחד/s);
  ok('owner agreement on a sale + rent property: "מכירה" and "השכרה" blocks, each price + fee; rent fee up to 12; the preview has both lines; sent with two fees; the row shows them');

  // ── 3. the lead's card: tick matches → one order ──
  // the seed has one match per lead: a second property like the matched one (another address) gives two
  const lid = await page.evaluate(async () => {
    const l = activeDeals('lead').filter(l => l.contact?.phone && !l.is_draft).find(l => matchList({ lead: l }).length);
    const raw = PL_TEST_DB._db.owner.find(x => x.id === matchList({ lead: l })[0].owner.id);
    PL_TEST_DB._db.owner.push({ ...structuredClone(raw), id: crypto.randomUUID(), address: 'רחוב הדוגמה 9, קריית גת', created_at: new Date().toISOString() });
    await reload();
    return [l.id, matchList({ lead: findDeal('lead', l.id) }).length];
  });
  assert.ok(lid[1] >= 2, 'a lead with 2+ matches in the seed: ' + lid);
  await page.goto(BASE + `#/m/lead/${lid[0]}`); await page.waitForSelector('[data-ctab=matches]');
  await page.click('[data-ctab=matches]'); await page.waitForSelector('#m-card');
  assert.equal(await page.isVisible('#m-signbar'), false, 'no bar until something is ticked');
  // ticked from inside the page (a Playwright click scrolls the element into view by itself)
  const moved = await page.evaluate(() => { document.querySelector('.match-row:nth-child(2)').scrollIntoView({ block: 'center' }); const y = scrollY;
    document.querySelectorAll('.m-tick')[0].click(); document.querySelectorAll('.m-tick')[1].click(); return scrollY - y; });
  assert.equal(moved, 0, 'ticking never moves the screen');
  assert.equal((await page.textContent('#m-sign')).trim(), 'החתמת מתעניין על 2 נכסים');
  assert.equal(await page.locator('.match-row.picked').count(), 2);
  await page.click('#m-all'); assert.equal(await page.locator('.match-row.picked').count(), 0); assert.equal(await page.isVisible('#m-signbar'), false);
  await page.click('#m-all'); const all = await page.locator('[data-pick]:not(:disabled)').count();
  assert.equal(await page.locator('.match-row.picked').count(), all);
  await page.click('#m-all'); await page.locator('.m-tick').nth(0).click(); await page.locator('.m-tick').nth(1).click();
  assert.ok(await noX());
  await shot('m03-lead-ticks');
  // the bar belongs to this screen only
  await page.click('[data-ctab=signs]'); assert.equal(await page.locator('#m-signbar').count(), 0);
  await page.click('[data-ctab=matches]'); await page.waitForSelector('#m-signbar:not([hidden])');
  assert.equal(await page.locator('.match-row.picked').count(), 2, 'the ticks are kept while the card is open');
  ok('lead card: ticks on the matches; the bar "החתמת מתעניין על 2 נכסים" shows only then; סימון הכול / ניקוי הסימון; the screen does not jump; the ticks survive a tab switch');

  await page.click('#m-sign'); await page.waitForSelector('#mss-form');
  const sheet = await page.innerText('#mss-form');
  assert.match(sheet, /מסמך אחד, חתימה אחת/); assert.equal(await page.locator('.mss-props li').count(), 2);
  const picked = await page.evaluate(() => [...Pick.ids].map(id => findDeal('owner', id)));
  for (const o of picked) if (o.address) assert.ok(!sheet.includes(o.address), 'no address in the sheet');
  const kinds = picked.map(o => o.deal_kind);
  assert.equal(await page.isVisible('#mss_fs'), kinds.some(k => k !== 'rent')); assert.equal(await page.isVisible('#mss_fr'), kinds.some(k => k !== 'sale'));
  const feeId = await page.isVisible('#mss_fr') ? 'mss_fr' : 'mss_fs';
  await page.fill('#' + feeId, '0'); await page.click('#mss-send');
  assert.notEqual(await page.textContent(`#${feeId}-err`), '');
  await page.fill('#' + feeId, feeId === 'mss_fr' ? '2' : '2.5');
  assert.equal(await page.textContent(`#${feeId}-err`), '');
  assert.match(await page.innerText('#mss-line'), feeId === 'mss_fr' ? /בהשכרה: סך של 2 חודשי שכירות/ : /בקניה: סך של 2\.5%/);
  await shot('m04-sheet', true);
  const [pop2] = await Promise.all([page.waitForEvent('popup'), page.click('#mss-send')]);
  await pop2.waitForURL(/api\.whatsapp\.com/); const wa = decodeURIComponent(pop2.url()); await pop2.close();
  assert.match(wa, /לפרטי 2 נכסים/);
  for (const o of picked) for (const w of String(o.address || '').split(/[\s,]+/).filter(w => w.length >= 3 && !/\d/.test(w))) assert.ok(!wa.includes(w), 'address word in the WhatsApp: ' + w);
  const mc = await page.evaluate(() => PL_TEST_DB.calls.filter(c => c.signing).at(-1).signing);
  assert.deepEqual([mc.kind, mc.lead_id, mc.owner_deal_ids.length], ['client_order', lid[0], 2]);
  await page.waitForFunction(() => !document.querySelector('#dlg[open]'));
  assert.equal(await page.isVisible('#m-signbar'), false, 'the ticks are cleared after sending');
  ok('the sheet: 2 properties without addresses, a fee field per kind in it (checked, error clears), the wording preview; WhatsApp "לפרטי 2 נכסים" without any address word; one request with both properties');

  // the order shows on the lead's card and on both property cards; once signed, "נחתם" on each match
  await page.click('[data-ctab=signs]'); await page.waitForSelector('.sg-row');
  assert.match(await page.locator('.sg-row').first().innerText(), /2 נכסים/);
  const req = await page.evaluate(() => PL_TEST_DB._db.signing.at(-1));
  assert.equal(req.items.length, 2);
  await page.evaluate((id) => PL_TEST_DB.completeSigning ? PL_TEST_DB.completeSigning(id) : Object.assign(PL_TEST_DB._db.signing.find(r => r.id === id), { status: 'signed', signed_at: new Date().toISOString() }), req.id);
  await page.evaluate(async () => { Object.assign(S.data, await DB.loadSigning()); render(); });
  await page.click('[data-ctab=matches]'); await page.waitForSelector('#m-card');
  assert.equal(await page.locator('.m-signed').count(), 2); assert.equal(await page.locator('[data-pick]:disabled').count(), 2);
  for (const o of picked) {
    await page.goto(BASE + `#/m/owner/${o.id}`); await page.waitForSelector('[data-ctab=signs]'); await page.click('[data-ctab=signs]');
    await page.waitForSelector('.sg-row'); assert.ok((await page.locator('.sg-row').allInnerTexts()).some(t => t.includes(String(req.agreement_no))), 'on the property card too');
  }
  ok('the order: "2 נכסים" on the lead\'s agreements and on each property\'s card; once signed, each match shows "נחתם" and cannot be ticked again');

  assert.deepEqual(errors, []); ok('no console errors');
  console.log(`\nMulti-sign app tests passed: ${pass}`);
} catch (e) { console.error('\n✗ FAILED:', e.stack || e.message); console.error('errors:', errors); await page.screenshot({ path: SHOTS + 'failure-multisign.png', fullPage: true }).catch(() => {}); process.exitCode = 1; }
finally { await browser.close(); server.close(); }
