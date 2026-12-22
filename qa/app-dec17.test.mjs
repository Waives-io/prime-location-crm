// Headless QA of Leah's round of 2026-12-17 at phone size (375px): "היום" in three tabs (משימות | ליצירת קשר | פגישות,
// the "בלי קשר" rows in two closed groups), "שליחה לתפוצה" takes category OR source, the extra phone loses its +972.
// Usage: node app-dec17.test.mjs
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
// one client last spoken to long ago, so both groups of "ליצירת קשר" have someone
await ctx.addInitScript(() => {
  const db = PL_TEST_DB._db, cid = db.lead[0].contact_id;
  Object.assign(db.todaySettings, { lead: 2, owner: 2 });   // a short cadence: everyone is due today
  // sources: two clients came from פייסבוק
  const fb = db.options.find(o => o.list_key === 'lead_source' && o.value === 'פייסבוק').id;
  db.contacts.slice(-2).forEach(c => { c.lead_source_id = fb; });
  // a category on two leads (one of them also from פייסבוק when the seed overlaps)
  const cat = db.options.find(o => o.list_key === 'category')?.id || (db.options.push({ id: '33333333-0000-4000-8000-000000000020', list_key: 'category', value: 'קמעונאות', sort: 10 }), '33333333-0000-4000-8000-000000000020');
  db.lead.slice(0, 2).forEach(d => { d.category_ids = [cat]; });
  // and one client only in the database (never spoken to), added long ago
  db.contacts.push({ id: '33333333-0000-4000-8000-000000000010', phone: '053-2220001', name: 'שרון במאגר', entity_type: 'private', created_at: '2026-01-05T08:00:00Z' });
  db.lead.push({ id: '33333333-0000-4000-8000-000000000011', contact_id: '33333333-0000-4000-8000-000000000010', lead_date: '2026-01-05', status: 'active', closed_at: null, custom: {}, created_at: '2026-01-05T08:00:00Z' });
  db.contactCalls.push({ id: '33333333-0000-4000-8000-000000000001', contact_id: cid, at: '2026-08-01', created_at: '2026-08-01T08:00:00Z', type: 'שיחה', text: '', fu_date: null, fu_closed_at: null });
});
const page = await ctx.newPage();
// "היום" is empty on Friday and Saturday by design: run on a weekday whatever today is
{ const d = new Date(); while ([5, 6].includes(d.getDay())) d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); await page.clock.setFixedTime(d); }
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const tabCount = (v) => page.evaluate((v) => +document.querySelector(`.td-tabs input[value=${v}]`).closest('label').textContent.match(/\((\d+)\)/)[1], v);

try {
  await page.goto(BASE);
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.td-tabs');

  // ── "היום": three tabs ──
  const labels = (await page.locator('.td-tabs label').allInnerTexts()).map(s => s.replace(/\s*\(\s*\d+\s*\)/, '').trim());
  assert.deepEqual(labels.slice(0, 2), ['משימות', 'ליצירת קשר']);
  assert.equal(await page.isChecked('.td-tabs input[value=tasks]'), true, 'משימות first');
  const part = await page.evaluate(() => ({ since: tdRows.filter(r => r.kind === 'nocontact' && r.last).length, never: tdRows.filter(r => r.kind === 'nocontact' && !r.last).length,
    tasks: tdRows.filter(r => r.kind !== 'nocontact').length }));
  assert.ok(part.since >= 1 && part.never >= 1, JSON.stringify(part));
  assert.equal(await page.locator('#td-rows .td-row .td-tag:text-is("בלי קשר")').count(), 0, 'no "בלי קשר" rows among the tasks');
  assert.equal(await tabCount('contact'), part.since + part.never);
  const noX = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(noX, 'the tabs fit at 375px');
  await page.click('.td-tabs input[value=contact] + span'); await page.waitForSelector('[data-fold=c1]');
  const folds = (await page.locator('.td-fold').allInnerTexts()).map(s => s.trim());
  assert.match(folds[0], /^אין קשר מאז תאריך \(\d+\)$/); assert.match(folds[1], /^עוד לא נרשם קשר \(\d+\)$/);
  assert.equal(await page.locator('.td-row').count(), 0, 'both groups start closed');
  const y0 = await page.evaluate(() => document.querySelector('[data-fold=c1]').getBoundingClientRect().top);
  await page.click('[data-fold=c1]'); await page.waitForSelector('.td-row');
  const y1 = await page.evaluate(() => document.querySelector('[data-fold=c1]').getBoundingClientRect().top);
  assert.ok(Math.abs(y1 - y0) < 2, `the fold stays where it was when opened (${y0} → ${y1})`);
  assert.ok(await page.evaluate(() => !!document.querySelector('[data-fold=c1]').closest('.td-head').querySelector('.td-bulk')), '"בוצע" in the fold\'s own row');
  assert.equal(await page.locator('.td-row').count(), part.since);
  assert.match(await page.textContent('.td-row .td-why'), /אין קשר מאז/);
  await page.click('.td-row input[data-sel]'); assert.equal((await page.textContent('.td-bulk')).trim(), 'בוצע (1)');
  await page.click('[data-fold=c2]'); await page.waitForFunction((n) => document.querySelectorAll('.td-row').length === n, part.since + part.never);
  ok('היום: משימות | ליצירת קשר | פגישות; "אין קשר מאז" first, then "עוד לא נרשם קשר", each closed until tapped; ✓ works there');

  // ── "שליחה לתפוצה": category OR source ──
  const sets = await page.evaluate(() => {
    const people = bcPeople(), cat = people.flatMap(x => x.deals.flatMap(({ d }) => catIds(d)))[0];
    const src = people.map(x => x.c.lead_source_id).find(Boolean);
    BC = BC_FRESH('lead'); BC.f.types = ['lead', 'owner'];
    const ids = () => bcPool().map(c => c.id).sort();
    BC.f.cats = [cat]; const a = ids(); BC.f.cats = []; BC.f.srcs = [src]; const b = ids(); BC.f.cats = [cat]; const both = ids();
    return { a, b, both, union: [...new Set([...a, ...b])].sort(), cat, src };
  });
  assert.ok(sets.cat && sets.src, 'the seed has a category and a source ' + JSON.stringify(sets));
  assert.deepEqual(sets.both, sets.union, 'both filters = everyone in either');
  assert.ok(sets.both.length > Math.min(sets.a.length, sets.b.length));
  await page.evaluate(() => go('#/send')); await page.waitForSelector('.bc-or');
  assert.match(await page.textContent('.bc-or'), /כל מי שבקטגוריה שבחרת, וגם כל מי שמהמקור שבחרת/);
  ok('שליחה לתפוצה: a category and a source together bring everyone in either (not only those in both), with a one-line note');

  // ── the extra phone: no +972 ──
  await page.goto(BASE + '#/m/owner/new'); await page.waitForSelector('#phone2');
  await page.fill('#phone2', '+972 52-500-0616'); await page.locator('#phone2').blur();
  assert.equal(await page.inputValue('#phone2'), '052-5000616');
  await page.fill('#phone2', '+972 3-6123456'); await page.locator('#phone2').blur();
  assert.equal(await page.inputValue('#phone2'), '03-6123456');
  ok('טלפון נוסף: "+972 52-500-0616" shows as 052-5000616 (and a landline as 03-…) as soon as she leaves the field');

  assert.deepEqual(errors, []); ok('no console errors');
  console.log(`\nRound 2026-12-17 app tests passed: ${pass}`);
} catch (e) { console.error('\n✗ FAILED:', e.message); console.error('errors:', errors); process.exitCode = 1; }
finally { await browser.close(); server.close(); }
