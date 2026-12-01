// Headless QA of round 9 (018): "במו״מ" on matches, several purposes per property, project ordering, manual value,
// the client's own address, birthday, documents per property, and the category chips at phone size.
// Usage: node app-round9.test.mjs [--shots]
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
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
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'he-IL' });
await ctx.addInitScript(() => { window.PL_APP = { govmapToken: '', features: { signing: true } }; });
await ctx.addInitScript({ path: fileURLToPath(new URL('./local-db.js', import.meta.url)) });
await ctx.route(/openstreetmap|tile/, r => r.fulfill({ status: 204, body: '' }));
await ctx.route('https://nominatim.openstreetmap.org/**', r => r.fulfill({ contentType: 'application/json', body: '[]' }));
await ctx.route('https://photon.komoot.io/**', (route) => {
  const q = decodeURIComponent(new URL(route.request().url()).searchParams.get('q') || '');
  const features = q.includes('הרצל') ? [{ geometry: { coordinates: [34.65, 31.8] }, properties: { countrycode: 'IL', street: 'הרצל', housenumber: '5', city: 'אשדוד' } }] : [];
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ features }) });
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const shot = async (name, full = false) => { if (shots) { await mkdir(SHOTS, { recursive: true }); await page.waitForTimeout(400); await page.screenshot({ path: SHOTS + name + '.png', fullPage: full }); } };
const lastCall = (m) => page.evaluate((m) => PL_TEST_DB.calls.filter(c => c.module === m).at(-1).p, m);
const calls = () => page.evaluate(() => PL_TEST_DB.calls.length);
const waitCalls = (n) => page.waitForFunction((n) => PL_TEST_DB.calls.length > n, n);
const save = async () => { const n = await calls(); await page.click('#save'); await waitCalls(n); await page.waitForSelector('.card-head'); };
const dd = (k) => page.evaluate((k) => { const dt = [...document.querySelectorAll('.dl dt')].find(x => x.textContent === k); return dt ? dt.nextElementSibling.textContent.trim() : null; }, k);
const go = async (h, sel) => { await page.goto(BASE + h); await page.waitForSelector(sel); };

try {
  await page.goto(BASE);
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.td-body');
  const owner = await page.evaluate(() => PL_TEST_DB._db.owner[0].id);
  const lead = await page.evaluate(() => PL_TEST_DB._db.lead[0].id);

  /* ── several purposes + project + manual value (owner) ── */
  await page.evaluate(() => { location.hash = `#/m/owner/${PL_TEST_DB._db.owner[0].id}/edit`; }); await page.waitForSelector('#deal-form');
  assert.equal(await page.locator('#purpose_id').count(), 0, 'no single dropdown any more');
  assert.equal(await page.locator('#purpose_ids input:checked').count(), 1, 'the stored purpose is ticked');
  await page.click('#purpose_ids label:has-text("מחסן")');
  assert.equal(await page.isVisible('[data-field=project_name]'), false, 'project only for a company');
  await page.click('input[name=entity_type][value=company] + span');
  await page.fill('#company_name', 'כהן נכסים');
  assert.equal(await page.isVisible('[data-field=project_name]'), true);
  await page.fill('#project_name', '  מגדל   הים ');
  await page.click('input[name=deal_kind][value=sale] + span');
  await page.fill('#built_sqm', '500'); await page.fill('#plot_sqm', '1,000');
  assert.equal(await page.isVisible('[data-field=value_override]'), true);
  await page.fill('#value_override', '7,500,000');
  await save();
  let p = await lastCall('owner');
  assert.equal(p.purpose_ids.length, 2); assert.equal(p.purpose_id, p.purpose_ids[0]);
  assert.equal(p.project_name, 'מגדל הים'); assert.equal(p.value_override, 7500000);
  assert.equal(await dd('ייעוד'), 'חנות, מחסן'); assert.equal(await dd('פרויקט'), 'מגדל הים');
  const est = await dd('הערכת שווי');
  assert.match(est, /7,500,000.*\(ידנית\)/); assert.match(est, /לפי הנוסחה: ₪ 5,800,000/);
  await shot('r9-01-owner-card');
  ok('owner: several purposes (order kept, purpose_id = first), project for a company (spaces cleaned), manual value on the card with the formula below it');

  // another company property with a project that sorts first, and a newer property without a project
  await go('#/m/owner/new', '#deal-form');
  await page.fill('#phone', '0547771111'); await page.locator('#phone').blur();
  await page.fill('#name', 'יזם שני'); await page.click('input[name=entity_type][value=company] + span');
  await page.fill('#company_name', 'אלון יזמות'); await page.fill('#project_name', 'אלון');
  assert.ok(await page.locator('#project-names option[value="מגדל הים"]').count(), 'earlier project names are suggested');
  await save();
  await go('#/m/owner/new', '#deal-form');
  await page.fill('#phone', '0547772222'); await page.locator('#phone').blur(); await page.fill('#name', 'פרטי חדש');
  await save();
  await go('#/m/owner', '#rows .deal-row');
  const rows = await page.$$eval('#rows .deal-row', els => els.map(e => [e.classList.contains('has-project'), e.querySelector('.row-project')?.textContent.trim() || '', e.querySelector('.name').textContent]));
  assert.deepEqual(rows.map(r => r[0]), [true, true, false], 'projects first');
  assert.deepEqual(rows.map(r => r[1]), ['פרויקט אלון', 'פרויקט מגדל הים', ''], 'grouped א→ת, the project name on the row');
  assert.equal(rows[2][2], 'פרטי חדש');
  await page.fill('#q', 'אלון'); await page.waitForFunction(() => document.querySelectorAll('#rows .deal-row').length === 1);
  await page.fill('#q', '');
  await shot('r9-02-owner-list');
  ok('owners list: properties with a project first, grouped by project א→ת, light background + "פרויקט" line; the rest after; search finds the project');

  // switching to private clears the project
  await page.evaluate((id) => { location.hash = `#/m/owner/${id}/edit`; }, owner); await page.waitForSelector('#deal-form');
  await page.click('input[name=entity_type][value=private] + span');
  await save();
  assert.equal((await lastCall('owner')).project_name, null);
  ok('a private owner has no project');

  /* ── client address + birthday (lead) ── */
  await page.evaluate((id) => { location.hash = `#/m/lead/${id}/edit`; }, lead); await page.waitForSelector('#deal-form');
  assert.equal(await page.locator('[data-field=address] > label').innerText(), 'אזור חיפוש');
  const order = await page.$$eval('.form-section:first-of-type [data-field]', els => els.map(e => e.dataset.field));
  assert.ok(order.indexOf('caddr') === order.indexOf('email') + 1, 'client address right below the email');
  await page.fill('#caddr', 'הרצל 5 אשדוד');
  await page.waitForSelector('#caddr-results button');
  await page.click('#caddr-results button');
  assert.equal(await page.inputValue('#caddr'), 'הרצל 5, אשדוד');
  assert.equal(await page.locator('#form-map').count(), 1, 'only the search-area map, no second map');
  assert.ok(await page.isVisible('.company-only:has-text("של איש/אשת הקשר")'), 'company contact: "של איש/אשת הקשר"');
  await page.selectOption('#birth_month', '4'); await page.selectOption('#birth_day', '31');
  await page.click('#save');
  await page.waitForSelector('[data-field=birth_day].invalid');
  assert.match(await page.locator('#birth_day-err').innerText(), /באפריל יש 30 ימים/);
  await page.selectOption('#birth_day', '29'); await page.selectOption('#birth_month', '2'); await page.fill('#birth_year', '2023');
  await page.click('#save'); await page.waitForFunction(() => /28 ימים/.test(document.querySelector('#birth_day-err').textContent));
  await page.fill('#birth_year', '');
  await save();
  p = await lastCall('lead');
  assert.deepEqual([p.contact.address, p.contact.address_city, p.contact.address_lat, p.contact.address_lng], ['הרצל 5, אשדוד', 'אשדוד', 31.8, 34.65]);
  assert.deepEqual([p.contact.birth_day, p.contact.birth_month, p.contact.birth_year], [29, 2, null]);
  assert.equal(await dd('כתובת הלקוח/ה'), 'הרצל 5, אשדוד'); assert.equal(await dd('יום הולדת של איש/אשת הקשר'), '29 בפברואר');
  ok('lead: "אזור חיפוש" renamed; client address below the email with suggestions (city + point saved), no extra map; birthday day + month, year optional, impossible dates explained, 29/2 without a year');

  // editing the address text after a pick drops the point and the city
  await page.evaluate((id) => { location.hash = `#/m/lead/${id}/edit`; }, lead); await page.waitForSelector('#deal-form');
  await page.fill('#caddr', 'הרצל 5, אשדוד, דירה 3');
  await save();
  p = await lastCall('lead');
  assert.deepEqual([p.contact.address, p.contact.address_city, p.contact.address_lat], ['הרצל 5, אשדוד, דירה 3', null, null]);
  ok('changing the address text by hand keeps the text only (no stale city / point)');

  // a new deal for the same phone: stored values come in; a quick save never clears them; a different value is offered, not forced
  await go('#/m/owner/new', '#deal-form');
  assert.equal(await page.locator('#caddr').count(), 0, 'owner form has no client address');
  await page.fill('#phone', '054-1110001');
  const n0 = await calls();
  await page.click('#save');                       // blur → lookup in flight → save waits for it
  await waitCalls(n0); await page.waitForSelector('.card-head');
  p = await lastCall('owner');
  assert.deepEqual([p.contact.birth_day, p.contact.birth_month], [29, 2], 'the stored birthday is kept');
  assert.equal('address' in p.contact, false, 'owner never sends the client address');
  const stored = await page.evaluate(() => PL_TEST_DB._db.contacts.find(c => c.phone === '054-1110001'));
  assert.equal(stored.address, 'הרצל 5, אשדוד, דירה 3'); assert.equal(stored.birth_month, 2);
  assert.equal(stored.name, 'יוסי אברהם', 'name not doubled by the lookup');
  await go('#/m/lead/new', '#deal-form');
  await page.fill('#caddr', 'רחוב אחר 1');
  await page.fill('#phone', '054-1110001'); await page.locator('#phone').blur();
  await page.waitForSelector('#caddr-note:not([hidden])');
  assert.match(await page.locator('#caddr-note').innerText(), /הרצל 5, אשדוד, דירה 3/);
  assert.equal(await page.inputValue('#caddr'), 'רחוב אחר 1', 'not overwritten silently');
  assert.equal(await page.inputValue('#birth_month'), '2', 'empty birthday filled from the contact');
  await page.click('#caddr-note button');
  assert.equal(await page.inputValue('#caddr'), 'הרצל 5, אשדוד, דירה 3');
  page.once('dialog', d => d.accept());
  await page.evaluate((id) => { location.hash = `#/m/lead/${id}/edit`; }, lead); await page.waitForSelector('#deal-form');
  assert.equal(await page.inputValue('#birth_month'), '2');
  await page.fill('#phone', '0547773333'); await page.locator('#phone').blur();
  await page.waitForFunction(() => document.querySelector('#caddr').value === '' && document.querySelector('#birth_month').value === '');
  assert.equal(await page.inputValue('#name'), 'יוסי אברהם', 'name stays (as before)');
  ok('editing: a phone changed to another person clears the previous person\'s address + birthday (never copied)');
  page.once('dialog', d => d.accept());
  await go('#/m/lead/new', '#deal-form');
  ok('shared contact: a quick save keeps the stored birthday; owners never touch the client address; a different typed address gets "להשתמש בזה", never overwritten silently');

  /* ── במו״מ ── */
  page.once('dialog', d => d.accept());   // leave the unsaved form
  await go('#/matches', '#m-rows');
  await page.waitForSelector('#m-rows .match-row');
  const firstKey = await page.locator('#m-rows .match-row').first().getAttribute('data-key');
  const lastKey = await page.locator('#m-rows .match-row').last().getAttribute('data-key');
  await page.locator(`#m-rows [data-key="${lastKey}"] [data-a=progress]`).click();
  await page.waitForSelector(`#m-rows .match-row.in-progress[data-key="${lastKey}"]`);
  assert.equal(await page.locator('#m-rows .match-row').first().getAttribute('data-key'), lastKey, 'moves to the top');
  assert.match(await page.locator('#m-rows .match-row').first().locator('.m-progress').innerText(), /^במו״מ מ־\d{1,2}\/\d{1,2}$/);
  await shot('r9-03-progress');
  await page.click('input[name=mtab][value=progress] + span');
  assert.deepEqual(await page.$$eval('#m-rows .match-row', els => els.map(e => e.dataset.key)), [lastKey]);
  ok('"במו״מ": one tap marks it, yellow tag with the date, moves to the top; the "במו״מ" tab lists only those');

  const since = await page.evaluate(() => PL_TEST_DB._db.progress[0].since);
  await page.locator('#m-rows [data-a=unprogress]').click();
  await page.waitForSelector('#m-rows .state');
  await page.click('#toast button');
  await page.waitForSelector('#m-rows .match-row.in-progress');
  assert.equal(await page.evaluate(() => PL_TEST_DB._db.progress[0].since), since, 'undo restores the original date');
  ok('"ביטול במו״מ" removes it, "ביטול" in the toast brings it back with the original date');

  // dismissed wins; restoring brings the mark back
  await page.locator('#m-rows [data-a=dismiss]').click(); await page.click('#dlg [data-r="מחיר"]');
  await page.waitForSelector('#m-rows .state');
  await page.click('input[name=mtab][value=open] + span');
  assert.equal(await page.locator(`#m-rows [data-key="${lastKey}"]`).count(), 0);
  await page.click('input[name=mtab][value=dismissed] + span');
  await page.locator(`#m-rows [data-key="${lastKey}"] [data-a=restore]`).click();
  await page.click('input[name=mtab][value=progress] + span');
  await page.waitForSelector(`#m-rows .match-row.in-progress[data-key="${lastKey}"]`);
  assert.ok(firstKey);
  ok('a dismissed match leaves "במו״מ"; restoring it brings the mark back');

  // the property card's matches: in progress first
  const oid = lastKey.split('|')[1];
  await page.evaluate((id) => { location.hash = `#/m/owner/${id}`; }, oid); await page.waitForSelector('.card-head');
  await page.click('[data-ctab=matches]'); await page.waitForSelector('#m-card');
  assert.ok(await page.locator('#m-card .match-row').first().evaluate(e => e.classList.contains('in-progress')));
  ok('the card\'s top matches start with the one "במו״מ"');

  /* ── documents ── */
  const dir = join(tmpdir(), 'pl-r9'); await mkdir(dir, { recursive: true });
  const pdf = join(dir, 'מצגת נכס.pdf'); await writeFile(pdf, Buffer.from('%PDF-1.4 test'));
  const exe = join(dir, 'virus.exe'); await writeFile(exe, Buffer.from('MZ'));
  await page.click('[data-ctab=docs]'); await page.waitForSelector('#docs');
  assert.equal(await page.locator('#docs .doc-empty').count(), 1);
  await page.setInputFiles('#doc-input', exe);
  assert.match(await page.locator('#docs-err').innerText(), /רק PDF, PowerPoint או Word/);
  await page.setInputFiles('#doc-input', pdf);
  await page.waitForSelector('#docs .doc-list li');
  assert.equal(await page.locator('#docs .doc-name').innerText(), 'מצגת נכס.pdf');
  const up = await page.evaluate(() => PL_TEST_DB.calls.find(c => c.uploadDoc));
  assert.match(up.uploadDoc, new RegExp(`^${oid}/[0-9a-f-]{36}\\.pdf$`)); assert.equal(up.type, 'application/pdf');
  await shot('r9-04-docs');
  const popup = page.waitForEvent('popup');
  await page.click('#docs [data-a=open]');
  await (await popup).close();
  assert.ok(await page.evaluate(() => PL_TEST_DB.calls.some(c => c.docUrl)), 'a fresh link is made on tap');
  // a failed upload leaves no row
  await page.evaluate(() => { window.PL_TEST_FAIL_NEXT_DOC = true; });
  await page.setInputFiles('#doc-input', pdf);
  await page.waitForFunction(() => /ההעלאה נכשלה/.test(document.querySelector('#docs-err').textContent));
  assert.equal(await page.locator('#docs .doc-list li').count(), 1);
  // the file could not be removed from storage → the row comes back, so the delete can be retried
  await page.evaluate(() => { window.PL_TEST_FAIL_NEXT_DOCDEL = true; });
  await page.click('#docs [data-a=del]'); await page.click('#dlg [data-a=yes]');
  await page.waitForFunction(() => /המחיקה נכשלה/.test(document.querySelector('#toast')?.textContent || document.body.textContent));
  assert.equal(await page.locator('#docs .doc-list li').count(), 1, 'still listed after a failed file delete');
  await page.click('#docs [data-a=del]'); await page.click('#dlg [data-a=yes]');
  await page.waitForSelector('#docs .doc-empty');
  assert.ok(await page.evaluate(() => PL_TEST_DB.calls.some(c => c.deleteDoc)), 'the file is deleted too');
  assert.equal(await page.locator('#docs').evaluate(e => e.compareDocumentPosition(document.querySelector('.card-head')) & Node.DOCUMENT_POSITION_PRECEDING), 2);
  ok('documents on the property card: PDF / PowerPoint / Word only, upload → listed, opens with a fresh link, failed upload leaves nothing, delete asks and removes the file');

  // never in the share dialog
  await page.click('#card-menu'); await page.click('.pop button:has-text("שיתוף הנכס")');
  await page.waitForSelector('#dlg[open]');
  assert.ok(!/מסמך|מצגת/.test(await page.locator('#dlg').innerText()), 'no documents in sharing');
  await page.keyboard.press('Escape');
  ok('sharing never offers the documents');

  /* ── chips at phone size ── */
  await page.setViewportSize({ width: 375, height: 812 });
  await go('#/m/owner/new', '#deal-form');
  const box = await page.locator('#category_ids').evaluate(e => ({ ov: getComputedStyle(e).overflowY, h: e.scrollHeight - e.clientHeight, chip: e.querySelector('label').getBoundingClientRect().height }));
  assert.equal(box.h, 0, 'no inner scroll box'); assert.ok(box.chip <= 40, `compact chips (${box.chip}px)`);
  const links = await page.locator('[data-field=category_ids] .chip-links').boundingBox(), lastChip = await page.locator('#category_ids label').last().boundingBox();
  assert.ok(links.y >= lastChip.y + lastChip.height, '"+ חדש" below the last chip, never over it');
  await page.locator('[data-field=category_ids]').scrollIntoViewIfNeeded(); await shot('r9-05-chips-phone');
  ok('phone (375px): category chips compact, no inner scroll, "+ חדש" under the chips');

  assert.deepEqual(errors.filter(e => !/^Error: network/.test(e)), []); ok('no JS errors (besides the simulated upload failure)');
  console.log(`\nApp round 9 passed: ${pass}`);
} catch (e) { console.error('\n✗ FAILED:', e.message); await shot('r9-fail', true).catch(() => {}); process.exitCode = 1; }
finally { await browser.close(); server.close(); }
