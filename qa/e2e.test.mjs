// Headless QA of index.html against the in-memory QA data layer (qa/local-db.js).
// Usage: node e2e.test.mjs [--shots]   (screenshots go to qa/screens/)
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screens/', import.meta.url));
const shots = process.argv.includes('--shots');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^[\\/]+/, '') || 'index.html';
  try { const body = await readFile(join(ROOT, p)); res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'he-IL', hasTouch: false });
await ctx.addInitScript(() => { window.PL_APP = { govmapToken: '' }; }); // GovMap off here (its key works only on the live domain; govmap.test.mjs covers it)
await ctx.addInitScript({ path: fileURLToPath(new URL('./local-db.js', import.meta.url)) });
let geoCalls = 0, photonCalls = 0;
await ctx.route('https://photon.komoot.io/**', (route) => {
  photonCalls++;
  if (!route.request().url().includes('lang=default')) throw new Error('Photon must be asked for local (Hebrew) names: lang=default');
  const q = decodeURIComponent(new URL(route.request().url()).searchParams.get('q') || '');
  const features = q.includes('חולון') ? [{ geometry: { coordinates: [34.8035, 32.0167] },
    properties: { countrycode: 'IL', name: 'אזור התעשייה חולון', district: 'אזור תעשייה ב', city: 'חולון' } }]
    : q.includes('קריית גת') ? [{ geometry: { coordinates: [34.77, 31.61] }, properties: { countrycode: 'IL', name: 'קריית גת', city: 'קריית גת' } }] : [];
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ type: 'FeatureCollection', features }) });
});
await ctx.route('https://nominatim.openstreetmap.org/**', (route) => {
  geoCalls++;
  const u = route.request().url();
  const body = u.includes('/reverse')
    ? { display_name: 'הגפן 5, קריית גת', address: { road: 'הגפן', house_number: '5', city: 'קריית גת' } }
    : decodeURIComponent(u).includes('הרצל 12') ? [{ lat: '31.6105', lon: '34.7705', display_name: 'הרצל 14, קריית גת', address: { road: 'הרצל', house_number: '14', city: 'קריית גת' } }]
    : decodeURIComponent(u).includes('הרצל 20') ? [{ lat: '31.6107', lon: '34.7707', display_name: 'הרצל 20, קריית גת', address: { road: 'הרצל', house_number: '20', city: 'קריית גת' } }]
    : [{ lat: '31.6100', lon: '34.7700', display_name: 'קריית גת, מחוז הדרום, ישראל', address: { city: 'קריית גת' } }];
  route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|network|Invalid login credentials|should be different/.test(m.text())) errors.push(m.text()); });

let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };
const shot = async (name, full = false) => { if (shots) { await mkdir(SHOTS, { recursive: true }); await page.waitForTimeout(500); await page.screenshot({ path: SHOTS + name + '.png', fullPage: full }); } };
const text = (sel) => page.locator(sel).innerText();
const fill = async (sel, v) => { await page.fill(sel, v); await page.locator(sel).blur(); };
const radio = (name, value) => page.locator(`label:has(> input[name="${name}"][value="${value}"])`).click();
const cardMenu = async (label) => { await page.evaluate(() => scrollTo(0, 0)); await page.click('#card-menu'); await page.click(`.pop button:has-text("${label}")`); };
const newDeal = async (module) => { await page.evaluate((m) => { location.hash = '#/m/' + m; }, module); await page.click('.add-btn'); await page.waitForSelector('#deal-form'); };

try {
  /* ── login ── */
  await page.goto(BASE);
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
  await shot('01-login');
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'wrong');
  await page.click('button[type=submit]');
  await page.waitForSelector('#login-err:has-text("שגויים")');
  ok('login: wrong password → Hebrew error');
  await page.click('.eye');
  assert.equal(await page.getAttribute('#password', 'type'), 'text');
  ok('login: eye icon shows the password');
  await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]');
  await page.waitForSelector('.td-body');
  assert.equal(await text('.topbar h1'), 'למי לפנות היום');
  ok('home: "היום" (who to contact today)');
  await shot('02-home');
  await page.reload(); await page.waitForSelector('.td-body');
  ok('session remembered after reload');

  /* change password (הגדרות → החשבון → שינוי סיסמה) */
  await page.click('.bottom-nav .nav-settings'); await page.click('.ms-account [data-act=password]');
  await page.fill('#pw1', 'short'); await page.locator('#pw1').blur();
  assert.equal(await text('#pw1-err'), 'הסיסמה צריכה להכיל לפחות 8 תווים');
  await page.fill('#pw1', 'qa-pass-1234'); await page.fill('#pw2', 'qa-pass-9999');
  await page.click('#pw-form button[type=submit]');
  assert.equal(await text('#pw2-err'), 'הסיסמאות לא זהות');
  await page.fill('#pw2', 'qa-pass-1234'); await page.click('#pw-form button[type=submit]');
  await page.waitForSelector('#pw1-err:has-text("שונה מהנוכחית")');
  await page.fill('#pw1', 'new-pass-5678'); await page.fill('#pw2', 'new-pass-5678');
  await page.click('#pw-form button[type=submit]');
  await page.waitForSelector('#toast.show:has-text("הסיסמה עודכנה")');
  assert.equal(await page.evaluate(() => document.querySelector('#dlg').open), false);
  ok('change password: min length, match check, same-password error, success toast');

  /* ── list, archive, search ── */
  await page.click('.bottom-nav .nav-clients');
  await page.waitForSelector('#rows li a');
  assert.equal(await page.locator('#rows li a').count(), 3);   // 2 active + 1 archived
  assert.equal(await page.locator('.bottom-nav a[aria-current=page]').innerText(), 'לקוחות');
  assert.equal(await page.getAttribute('.list-bar [role=tab][aria-selected=true]', 'href'), '#/m/lead');
  await shot('03-list');
  assert.equal(await page.locator('#st-btn').count(), 0);   // no "פעילים / ארכיון" filter: everyone is listed
  assert.equal(await page.locator('#rows .row-chip:text-is("ארכיון")').count(), 1);
  await shot('04-archive');
  await page.fill('#q', 'לוי'); assert.equal(await page.locator('#rows li a').count(), 1);
  assert.match(await text('#rows'), /מתעניין[\s\S]*ארכיון|ארכיון[\s\S]*מתעניין/);
  await page.fill('#q', 'אין כזה'); assert.match(await text('#rows'), /לא נמצאו תוצאות/);
  await page.fill('#q', '0541110001'); assert.equal(await page.locator('#rows li a').count(), 2);
  await page.fill('#q', 'אברהם לוגיסטיקה'); assert.equal(await page.locator('#rows li a').count(), 2);
  await page.fill('#q', 'מירב');   // an owner, searched from the leads tab
  assert.equal(await page.locator('#rows li a').count(), 1); assert.match(await page.getAttribute('#rows li a', 'href'), /^#\/m\/owner\//);
  assert.match(await text('#rows'), /בעלים/);
  await page.fill('#q', '');
  ok('list: no status filter (archived row marked "ארכיון"); one search for leads AND owners, each row marked; name, phone, company; empty state');
  assert.deepEqual((await page.locator('.bottom-nav a').allInnerTexts()).map(s => s.trim()), ['היום', 'יומן', 'התאמות', 'לקוחות', 'הגדרות']);
  assert.equal(await page.locator('.add-btn').innerText(), 'מתעניין'); assert.equal(await page.locator('.fab, .nav-new, .new-top').count(), 0);
  ok('phone: bottom bar היום · התאמות · לקוחות · הגדרות; one "+ מתעניין" next to the tabs (no big "+ חדש")');

  /* close / restore from the card's ⋮ menu */
  await page.locator('#rows li.deal-row a').first().click(); await page.waitForSelector('#card-menu');
  await cardMenu('סגירת עסקה');
  await page.click('dialog button:has-text("לא רלוונטית")');
  await page.waitForSelector('.card-meta .chip.archived');
  await page.click('#toast .toast-act');
  await page.waitForSelector('.card-meta .chip.active');
  ok('card ⋮ → "סגירת עסקה" → reason → archived; "ביטול" in the toast brings it back');
  await page.click('.back'); await page.waitForSelector('#rows li.deal-row');
  await page.locator('#rows li.deal-row:has(.row-chip:text-is("ארכיון")) a').first().click(); await page.waitForSelector('#card-menu');
  await cardMenu('החזרה לפעילות');
  await page.waitForSelector('.card-meta .chip.active');
  await page.click('.back'); await page.waitForSelector('#rows');
  assert.equal(await page.locator('#rows li.deal-row').count(), 3);
  await page.locator('#rows li.deal-row a').nth(2).click(); await page.waitForSelector('#card-menu');
  await cardMenu('סגירת עסקה'); await page.click('dialog button:has-text("נסגרה")');
  await page.waitForSelector('.card-meta .chip.archived');
  await page.click('.back'); await page.waitForSelector('#rows');
  assert.equal(await page.locator('#rows li.deal-row').count(), 3); assert.equal(await page.locator('#rows .row-chip:text-is("ארכיון")').count(), 1);
  ok('archived card: ⋮ → "החזרה לפעילות" restores it');

  /* ── new lead: validation ── */
  await page.click('.add-btn');
  await page.waitForSelector('#deal-form');
  assert.equal(await page.locator('.back').innerText(), 'חזרה');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.back'), '::before').content), '"→"');
  ok('form: back control with text, arrow points right (RTL)');
  await page.click('#save');
  await page.waitForSelector('[data-field=phone].invalid');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'phone');
  const errFields = await page.locator('.field.invalid').evaluateAll(els => els.map(e => e.dataset.field));
  assert.deepEqual(errFields, ['phone', 'name']);
  const errCount = errFields.length;
  assert.equal(await page.locator('.req:visible').count(), 2); // only phone + name carry the * (company name is hidden)
  ok(`save on empty form → only phone + name are required (${errCount} inline errors), focus on phone`);
  await fill('#phone', '12345');
  assert.equal(await text('#phone-err'), 'מספר נייד צריך להכיל 10 ספרות ולהתחיל ב-05');
  await page.fill('#phone', '052-111');
  assert.equal(await text('#phone-err'), 'מספר נייד צריך להכיל 10 ספרות ולהתחיל ב-05');
  ok('phone: error on blur, still shown while typing invalid');

  /* existing phone prefill */
  await fill('#phone', '+972 52-111-0002');
  await page.waitForSelector('#existing-note:not([hidden])');
  assert.equal(await page.inputValue('#phone'), '052-1110002');
  assert.equal(await page.inputValue('#name'), 'מירב כהן');
  assert.equal(await text('#phone-err'), '');
  assert.equal(await text('#existing-note'), 'לקוח קיים – אין צורך למלא שוב פרטים');
  ok('existing phone (+972 format) → normalized, "לקוח קיים – אין צורך למלא שוב פרטים", name prefilled');

  /* stale phone lookup must not overwrite a newer phone */
  await page.evaluate(() => { const f = PL_TEST_DB.findContact.bind(PL_TEST_DB);
    PL_TEST_DB.findContact = async (p) => { if (p === '054-1110001') await new Promise(r => setTimeout(r, 400)); return f(p); }; });
  await fill('#phone', '0541110001');
  await page.fill('#phone', '0521110002'); await page.locator('#phone').blur();
  await page.waitForTimeout(600);
  assert.equal(await page.inputValue('#name'), 'מירב כהן');
  ok('slow lookup for an older phone does not overwrite the newer contact');

  /* + חדש in dropdown keeps typed data */
  await fill('#size_min', '3'); await fill('#size_max', '2');
  await page.click('#save');
  assert.equal(await text('#size_min-err'), 'הערך ב"עד" צריך להיות גדול מהערך ב"מ־"');
  await fill('#size_min', '2'); await fill('#size_max', '3');
  assert.equal(await text('#size_min-err'), '');
  ok('size range: from / to, reversed range explained inline');
  await page.click('#need_ids label:has-text("לקנות")'); await page.click('#need_ids label:has-text("להשקעה")');
  await page.click('[data-field=need_ids] .chip-new');
  await page.fill('#need_ids-new input', 'לחכור');
  await page.click('#need_ids-new button:has-text("הוספה")');
  await page.waitForFunction(() => [...document.querySelectorAll('#need_ids input:checked')].length === 3);
  assert.deepEqual(await page.locator('#need_ids label:has(input:checked)').allInnerTexts(), ['לקנות', 'להשקעה', 'לחכור']);
  assert.equal(await page.inputValue('#name'), 'מירב כהן');
  assert.equal(await page.inputValue('#size_min'), '2');
  ok('"צורך" takes several choices; "+ חדש" adds "לחכור", ticks it, keeps everything typed');

  await page.click('[data-field=purpose_ids] .opt-edit');
  const rowOf = (v) => page.locator('.opt-rows li').filter({ has: page.locator(`input[value="${v}"]`) });
  const mrl = rowOf('מרלוג');
  assert.match(await mrl.locator('.hint').first().innerText(), /בשימוש ב-1 רשומות/);
  await mrl.locator('input').fill('מרלוג / לוגיסטיקה');
  assert.equal(await mrl.locator('.warn').isVisible(), true);
  await mrl.locator('[data-a=save]').click();
  await page.waitForSelector('.opt-rows input[value="מרלוג / לוגיסטיקה"]');
  const off = rowOf('פרטי');
  await off.locator('[data-a=remove]').click();
  assert.match(await off.locator('.confirm').innerText(), /להסיר את "פרטי"/);
  await off.locator('[data-a=remove-yes]').click();
  await page.waitForFunction(() => !document.querySelector('.opt-rows input[value="פרטי"]'));
  await page.click('dialog [data-a=close]');
  await page.waitForFunction(() => [...document.querySelectorAll('#purpose_ids label')].some(o => o.textContent === 'מרלוג / לוגיסטיקה'));
  const purposeOpts = await page.locator('#purpose_ids label').allInnerTexts();
  assert.ok(purposeOpts.includes('מרלוג / לוגיסטיקה') && !purposeOpts.includes('פרטי') && !purposeOpts.includes('מרלוג'));
  assert.equal(await page.inputValue('#name'), 'מירב כהן');
  ok('"עריכת הרשימה": rename warns when in use, remove hides value; form keeps typed data');
  await page.click('#purpose_ids label:has-text("מחסן")'); await page.click('#purpose_ids label:has-text("מסחר")');
  assert.equal(await page.locator('#purpose_ids input:checked').count(), 2);
  ok('"ייעוד" (leads) takes several choices too');
  await radio('size_unit', 'dunam');
  await fill('#height_m', '7');
  await page.fill('#address', 'אזור התעשיה חולון'); await page.click('#geo-go');
  await page.click('#geo-results button');
  await page.waitForSelector('.leaflet-marker-icon');
  assert.equal(await page.inputValue('#address'), 'אזור התעשייה חולון, חולון');
  ok('approximate search "אזור התעשיה חולון" (missing י) finds the zone, fills the one address field + pin');
  assert.equal(await page.locator('path.leaflet-interactive').count(), 1);
  assert.equal(await page.getAttribute('#radius', 'max'), '40000');
  await page.locator('#radius').fill('40000');
  assert.equal(await text('#radius-out'), '40 ק״מ');
  await page.locator('#radius').fill('10000');
  assert.equal(await text('#radius-out'), '10 ק״מ');
  ok('map: address search → pin + radius circle, slider 10 km');
  await fill('#budget_value', '1500000');
  assert.equal(await page.inputValue('#budget_value'), '1,500,000');
  await radio('budget_currency', 'USD');
  assert.equal(await page.locator('[data-field=budget_value] .affix span').innerText(), '$');
  await page.fill('#needed_by', '2027-02-01');
  await shot('05-form-lead', true);

  /* leaving a dirty form asks first */
  let asked = 0;
  page.once('dialog', d => { asked++; d.dismiss(); });
  await page.click('.back');
  await page.waitForTimeout(200);
  assert.equal(asked, 1);
  assert.equal(await page.inputValue('#name'), 'מירב כהן');
  ok('back on a form with typing → confirm; cancel keeps everything');

  /* save failure keeps data, retry uses same id */
  await page.evaluate(() => { window.PL_TEST_FAIL_NEXT_SAVE = true; });
  await page.click('#save');
  await page.waitForSelector('#toast.show:has-text("השמירה נכשלה")');
  assert.equal(await page.inputValue('#name'), 'מירב כהן');
  assert.equal(await page.isEnabled('#save'), true);
  await page.click('#save');
  await page.waitForSelector('.card-head');
  const calls = await page.evaluate(() => PL_TEST_DB.calls.map(c => c.p.id));
  assert.equal(calls.length, 2); assert.equal(calls[0], calls[1]);
  ok('save fails → data kept, retry succeeds with the same deal id (no duplicate)');

  /* card */
  assert.match(await text('.dl'), /לקנות, להשקעה, לחכור/);
  assert.match(await text('.dl'), /ייעוד\s*מחסן, מסחר/);
  const sent = await page.evaluate(() => PL_TEST_DB.calls.at(-1).p);
  assert.equal(sent.need_ids.length, 3); assert.equal(sent.need_id, sent.need_ids[0]);
  assert.equal(sent.purpose_ids.length, 2); assert.equal(sent.purpose_id, sent.purpose_ids[0]);
  assert.match(await text('.dl'), /2–3 דונם/);
  assert.match(await text('.dl'), /דדליין/);
  assert.equal(await page.locator('#card-photos').count(), 0);
  assert.match(await text('.dl'), /\$ 1,500,000 סה״כ/);
  assert.match(await text('.dl'), /אזור התעשייה חולון/);
  ok('budget in $ shown on the card; lead keeps the address / area');
  assert.equal(await page.getAttribute('.card-phone a.wa', 'href'), 'https://api.whatsapp.com/send/?phone=972521110002');
  assert.equal(await page.getAttribute('.card-phone a[data-ret=call]', 'href'), 'tel:0521110002');
  ok('card: details, WhatsApp wa.me/972… and tel: links');
  await shot('06-card-lead', true);

  /* duplicate */
  await cardMenu('שכפול');
  await page.waitForSelector('#deal-form');
  assert.equal(await text('.topbar h1'), 'שכפול עסקה');
  assert.equal(await page.inputValue('#name'), 'מירב כהן');
  assert.equal(await page.inputValue('#height_m'), '7');
  assert.equal(await page.locator('#need_ids input:checked').count(), 3);
  await page.click('#need_ids label:has-text("לקנות")'); await page.click('#need_ids label:has-text("לקנות")'); // off + on → now picked last
  const today = await page.evaluate(() => todayISO());
  assert.equal(await page.inputValue('#lead_date'), today);
  /* add custom field inside the form */
  await page.click('.add-field[data-section=property]');
  await page.fill('#nf_label', 'קומה'); await page.selectOption('#nf_type', 'number');
  await page.click('#nf_save');
  await page.waitForSelector('.cf-list[data-section=property] .field label:has-text("קומה")');
  await page.locator('.cf-list[data-section=property] input').fill('3');
  await page.click('#save');
  await page.waitForSelector('.card-head');
  assert.match(await text('.dl'), /קומה\s*3/);
  assert.match(await text('.dl'), /להשקעה, לחכור, לקנות/); // needs keep the order they were picked in
  const dtOrder = await page.locator('.dl dt').allInnerTexts();
  assert.ok(dtOrder.indexOf('קומה') > dtOrder.indexOf('גובה נדרש') && dtOrder.indexOf('קומה') < dtOrder.indexOf('אזור חיפוש'), dtOrder.join(','));
  ok('duplicate: prefilled form, today\'s date; "+ שדה חדש" inside "הנכס" appears there in the form and on the card');
  const leadsActive = await page.evaluate(() => PL_TEST_DB._db.lead.filter(d => d.status === 'active').length);
  assert.equal(leadsActive, 4);

  /* archive + restore */
  await cardMenu('סגירת עסקה');
  await page.click('dialog button:has-text("נסגרה")');
  await page.waitForSelector('.card-meta .chip.archived');
  assert.equal(await text('.card-meta .chip'), 'נסגרה');
  ok('close deal → reason "נסגרה" → archived');
  await cardMenu('החזרה לפעילות');
  await page.waitForSelector('.card-meta .chip.active');
  assert.equal(await text('.card-meta .chip'), 'פעילה');
  ok('archive → "החזרה לפעילות" restores');

  /* ── round 2: phone + name only, broker, exact address, paste, no photos for leads ── */
  await newDeal('lead');
  assert.equal(await page.locator('#photo-input').count(), 0);
  assert.match(await text('[data-field=needed_by] label'), /דדליין/);
  await page.locator('#phone').focus();
  await page.evaluate(() => { const el = document.querySelector('#phone'); const dt = new DataTransfer(); dt.setData('text/plain', '\u202a+972 52-333-4444\u202c');
    el.value = dt.getData('text/plain'); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true })); });
  await page.waitForFunction(() => document.querySelector('#phone').value === '052-3334444');
  ok('phone pasted from iPhone contacts (hidden marks, +972) is cleaned at once');
  await fill('#name', 'דני מתווך');
  await radio('entity_type', 'broker');
  assert.equal(await page.isVisible('#broker_license'), true); assert.equal(await page.isHidden('#company_name'), true);
  await fill('#broker_license', '31234');
  await page.fill('#address', 'הרצל 15, קריית גת'); await page.click('#geo-go');
  await page.click('#geo-results button');
  await page.waitForSelector('#geo-note:not([hidden])');
  assert.equal(await page.inputValue('#address'), 'הרצל 15, קריית גת');
  assert.equal(await page.locator('.leaflet-marker-draggable').count(), 1);
  ok('exact address: the typed house number is kept, approximate pin is flagged and can be dragged');
  const mapBox = await page.locator('#form-map').boundingBox();
  await page.mouse.click(mapBox.x + 70, mapBox.y + 70);
  await page.waitForFunction(() => document.querySelector('#geo-note').hidden);
  assert.equal(await page.inputValue('#address'), 'הרצל 15, קריית גת');
  ok('tapping the map places the exact spot: the "approximate" note goes away, the typed address stays');
  assert.deepEqual(await page.evaluate(() => [Geo.typedNumber('רמת הגולן 11 חולון'), Geo.typedNumber('הרצל 15א, קריית גת'),
    Geo.isExact({ hn: '11', city: 'ירושלים' }, 'רמת הגולן 11 חולון'), Geo.isExact({ hn: '11', city: 'חולון' }, 'רמת הגולן 11 חולון')]),
    ['11', '15א', false, true]);
  ok('house number read correctly ("11 חולון" is 11, "15א" keeps the letter); same number in another city is not exact');
  await page.fill('#address', 'הרצל 12, קריית גת'); await page.click('#geo-go');
  await page.waitForSelector('#geo-results button:has-text("הרצל 14")'); await page.click('#geo-results button');
  assert.equal(await page.inputValue('#address'), 'הרצל 12, קריית גת');
  assert.equal(await page.isVisible('#geo-note'), true);
  await page.fill('#address', 'הרצל 20, קריית גת'); await page.click('#geo-go');
  await page.waitForSelector('#geo-results button:has-text("הרצל 20")'); await page.click('#geo-results button');
  assert.equal(await page.inputValue('#address'), 'הרצל 20, קריית גת');
  assert.equal(await page.isHidden('#geo-note'), true);
  ok('a result with another house number (14 for 12) stays approximate; the same number counts as exact');
  await page.click('#save'); await page.waitForSelector('.card-head');
  const cardTxt = await text('.content');
  assert.match(cardTxt, /מתווך/); assert.match(cardTxt, /31234/); assert.match(cardTxt, /הרצל 20, קריית גת/);
  assert.doesNotMatch(cardTxt, /NaN|undefined|null/);
  ok('broker contact with licence number; a lead saves with only phone + name + address, card has no empty junk');
  await page.click('.back'); await page.waitForSelector('#rows');
  await page.click('.add-btn'); await page.waitForSelector('#deal-form');
  await fill('#phone', '0523335555'); await fill('#name', 'רק שם');
  await page.click('#save'); await page.waitForSelector('.card-head');
  assert.equal(await page.locator('#card-map').count(), 0);
  assert.doesNotMatch(await text('.content'), /NaN|undefined|null|₪ 0/);
  ok('a lead with phone + name only: saved, card without map or empty values');
  await page.click('.back'); await page.waitForSelector('#rows');
  assert.doesNotMatch(await text('#rows'), /NaN|undefined|null/);
  ok('list rows cope with empty fields');

  /* ── owner: rent + rented → yield ── */
  await page.click('.list-bar [role=tab][href="#/m/owner"]');
  await page.waitForSelector('.add-btn:has-text("בעלים")');
  await page.click('.add-btn');
  await page.waitForSelector('#deal-form');
  assert.equal(await page.locator('#entity_type label:visible').count(), 2); // owners: פרטי / חברה only
  assert.match(await text('[data-field=photos] .lbl'), /עד 5 קבצים, תמונה עד 30MB/);
  assert.doesNotMatch(await text('[data-field=photos] .lbl'), /לא חובה/);
  await fill('#phone', '053 999 8887');
  assert.equal(await page.inputValue('#phone'), '053-9998887');
  assert.equal(await page.isHidden('#existing-note'), true);
  await fill('#name', 'בעלים חדש');
  await radio('entity_type', 'company');
  await page.click('#save');
  await page.waitForSelector('[data-field=company_name].invalid');
  await fill('#company_name', 'חברת בדיקה');
  await page.click('#purpose_ids label:has-text("חנות")');   // owners: several purposes (018)
  await fill('#built_sqm', '100'); await fill('#plot_sqm', '120');
  await page.locator('#form-map').click({ position: { x: 180, y: 120 } });
  await page.waitForFunction(() => document.querySelector('#address').value === 'הגפן 5, קריית גת');
  ok('owner map tap → pin + address filled from reverse search (editable)');
  assert.equal(await page.locator('[data-field=photos] .lbl').innerText().then(t => t.startsWith('תמונות / סרטונים')), true);
  assert.equal(await page.getAttribute('#photo-input', 'accept'), 'image/*');   // videos: built, off
  await radio('entity_type', 'company');
  await fill('#company_number', '515555555');
  /* photos */
  const IMG = [fileURLToPath(new URL('../assets/photo-building.jpg', import.meta.url)), fileURLToPath(new URL('../assets/photo-warehouse.jpg', import.meta.url))];
  assert.equal(await page.evaluate(() => document.querySelector('[data-field=photos]').closest('section').querySelector('h2').textContent), 'הנכס');
  await page.setInputFiles('#photo-input', IMG);
  await page.waitForFunction(() => document.querySelectorAll('#photo-grid .ph:not(.pending)').length === 2);
  assert.equal(await page.evaluate(() => PL_TEST_DB.files.size), 4);
  const firstSrc = await page.locator('#photo-grid .ph').first().locator('img').getAttribute('src');
  await page.locator('#photo-grid .ph').nth(1).locator('[data-a=first]').click();
  assert.notEqual(await page.locator('#photo-grid .ph').first().locator('img').getAttribute('src'), firstSrc);
  await page.setInputFiles('#photo-input', [IMG[0], IMG[0], IMG[0], IMG[0]]);
  await page.waitForFunction(() => document.querySelectorAll('#photo-grid .ph:not(.pending)').length === 5);
  assert.match(await text('#photos-err'), /עד 5 תמונות/);
  assert.equal(await page.isHidden('#photo-add'), true);
  await page.locator('#photo-grid .ph').nth(4).locator('[data-a=remove]').click();
  await page.locator('#photo-grid .ph').nth(3).locator('[data-a=remove]').click();
  await page.locator('#photo-grid .ph').nth(2).locator('[data-a=remove]').click();
  assert.equal(await page.evaluate(() => PL_TEST_DB.files.size), 4);
  ok('photos: pick 2 (compressed + thumb uploaded), make first, max 5 with a Hebrew note, removing unsaved ones deletes their files');
  await radio('deal_kind', 'sale');   // since 028 a rent-only property has no sale price field (its rent goes in asking_rent)
  await fill('#asking_price', '2000000');
  await radio('is_rented', 'true');
  await page.fill('#monthly_rent', '10000');
  assert.equal(await text('#yield'), 'תשואה: 6.0%');
  ok('rent + rented → live yield "תשואה: 6.0%"');
  await shot('07-form-owner', true);
  await page.click('#save');
  await page.waitForSelector('.card-head');
  assert.match(await text('.dl'), /תשואה\s*6\.0%/);
  assert.doesNotMatch(await text('.dl'), /תיאור/);
  ok('owner rent deal saved without a description (optional), yield on card');
  await page.waitForFunction(() => document.querySelectorAll('#card-photos img').length === 2 && [...document.querySelectorAll('#card-photos img')].every(i => i.src.startsWith('blob:')));
  await page.locator('#card-photos button').nth(1).click();
  await page.waitForFunction(() => document.querySelector('#dlg[open] .lightbox img')?.src.startsWith('blob:'));
  assert.match(await text('#dlg .lb-nav'), /2 \/ 2/);
  await page.click('#dlg [data-a=next]'); assert.match(await text('#dlg .lb-nav'), /1 \/ 2/);
  await page.click('#dlg [data-a=close]');
  assert.equal(await page.evaluate(() => PL_TEST_DB._db.owner.find(d => d.address === 'הגפן 5, קריית גת').photos.length), 2);
  assert.equal(await page.evaluate(() => document.querySelector('#card-photos').closest('dd').previousElementSibling.textContent), 'תמונות / סרטונים');
  const ratios = await page.evaluate(() => [...document.querySelectorAll('#card-photos img')].map(i => { const r = i.getBoundingClientRect(); return [r.width / r.height, i.naturalWidth / i.naturalHeight]; }));
  ratios.forEach(([shown, real]) => assert.ok(Math.abs(shown - real) < 0.03, 'photo stretched: ' + shown + ' vs ' + real));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'card wider than the screen');
  ok('card: photos inside the property details at their own proportions (not stretched), no overflow; tap opens, tap opens the large view with next / previous');
  await page.click('.back'); await page.waitForSelector('#rows');
  await page.waitForFunction(() => document.querySelector('#rows .row-thumb')?.src.startsWith('blob:'));
  ok('list row shows the first photo as a thumbnail');
  await page.locator('#rows li a').filter({ hasText: 'בעלים חדש' }).click(); await page.waitForSelector('.card-head');
  await shot('08-card-owner', true);
  assert.deepEqual(await page.locator('.card-strip [role=tab]').allInnerTexts().then(a => a.map(s => s.replace(/\d+/g, '').trim())), ['פרטים', 'שיחות', 'התאמות', 'חתימות', 'מסמכים']);
  for (const w of [390, 375]) {
    await page.setViewportSize({ width: w, height: 844 });
    assert.ok(await page.$eval('.card-strip', el => el.scrollWidth <= el.clientWidth + 1), `owner card tabs fit at ${w}px`);
  }
  // a busy card: two-digit counts on every tab still fit on a 375px phone
  assert.ok(await page.$eval('.card-strip', el => { const keep = el.innerHTML;
    el.querySelectorAll('[role=tab]').forEach(t => { if (!t.querySelector('.cnt') && t.dataset.ctab !== 'info') t.insertAdjacentHTML('beforeend', '<span class="cnt num">12</span>'); });
    const fits = el.scrollWidth <= el.clientWidth + 1; console.log('strip', el.scrollWidth, el.clientWidth); el.innerHTML = keep; return fits; }), 'busy owner card tabs fit at 375px: ' + await page.$eval('.card-strip', el => { el.querySelectorAll('[role=tab]').forEach(t => { if (!t.querySelector('.cnt') && t.dataset.ctab !== 'info') t.insertAdjacentHTML('beforeend', '<span class="cnt num">12</span>'); }); return el.scrollWidth + '/' + el.clientWidth + ' ' + [...el.children].map(c => Math.round(c.getBoundingClientRect().width)).join(','); }));
  ok('owner card: tabs פרטים · שיחות · התאמות · חתימות · מסמכים, all on screen at 375px');

  /* owner sale → estimate */
  await page.click('.card-name a.pen');
  await page.waitForSelector('#deal-form');
  assert.equal(await page.inputValue('#company_name'), 'חברת בדיקה');
  await page.waitForFunction(() => document.querySelectorAll('#photo-grid .ph').length === 2);
  await page.locator('#photo-grid .ph').nth(1).locator('[data-a=remove]').click();
  assert.equal(await page.evaluate(() => PL_TEST_DB.files.size), 4); // a saved photo is deleted only after a successful save
  assert.equal(await page.isChecked('input[name=deal_kind][value=sale]'), true);   // saved as sale (028: kinds are tick boxes)
  assert.equal(await page.isVisible('#rent-block'), true);   // sale keeps "is it rented?" → rent → yield
  assert.equal(await text('#yield'), 'תשואה: 6.0%');
  await page.fill('#owner_notes', 'מושכר לרשת עד 2028');
  const sale = await text('#sale-calc');
  assert.match(sale, /מחיר למ״ר מבוקש: ₪ 20,000/);
  assert.match(sale, /הערכת שווי לפי הנוסחה: ₪ 856,000/);   // 100 sqm × 4,000 + 0.12 dunam × 3,800,000
  assert.match(sale, /הערכה/);
  await page.click('#save');
  await page.waitForSelector('.card-head');
  const saved = await page.evaluate(() => PL_TEST_DB._db.owner.find(d => d.address === 'הגפן 5, קריית גת'));
  assert.equal(saved.is_rented, true); assert.equal(saved.monthly_rent, 10000); assert.equal(saved.ai_price_per_sqm, null);
  assert.equal(saved.notes, 'מושכר לרשת עד 2028');
  assert.match(await text('.dl'), /תשואה\s*6\.0%/); assert.match(await text('.dl'), /מושכר לרשת עד 2028/);
  ok('sale + rented: monthly rent and yield on the sale too; owner notes saved and shown');
  assert.equal(saved.photos.length, 1); assert.equal(await page.evaluate(() => PL_TEST_DB.files.size), 2);
  ok('edit: removing a saved photo deletes its files after the save');
  await page.click('.card-name a.pen'); await page.waitForSelector('#deal-form');
  await page.setInputFiles('#photo-input', [IMG[1]]);
  await page.waitForFunction(() => document.querySelectorAll('#photo-grid .ph:not(.pending)').length === 2);
  assert.equal(await page.evaluate(() => PL_TEST_DB.files.size), 4);
  page.once('dialog', d => d.accept());
  await page.click('.back'); await page.waitForSelector('.card-head');
  await page.waitForFunction(() => PL_TEST_DB.files.size === 2);
  assert.equal(await page.evaluate(() => PL_TEST_DB._db.owner.find(d => d.address === 'הגפן 5, קריית גת').photos.length), 1);
  ok('leaving an edit without saving removes the photos uploaded in it; saved photos stay');
  assert.match(await text('.dl'), /הערכת שווי\s*₪ 856,000\s*\(הערכה · בנוי ₪ 400,000 · מגרש ₪ 456,000\)/);
  const dts = await page.locator('.dl dt').allInnerTexts();
  assert.equal(dts.indexOf('הערכת שווי'), dts.indexOf('שטח מגרש') + 1);
  ok('sale → asking ₪/sqm + "הערכת שווי" (built × 4,000 + plot dunams × 3.8M) labelled "הערכה"; on the card right after the areas, with the split');

  /* remove an added field */
  await page.goto(BASE + '#/m/lead/new'); await page.waitForSelector('#deal-form');
  await page.locator('[data-field^=cf_]').filter({ hasText: 'קומה' }).locator('.cf-remove').click();
  await page.click('#dlg [data-a=yes]');
  await page.waitForFunction(() => ![...document.querySelectorAll('[data-field^=cf_] label')].some(l => l.textContent.includes('קומה')));
  assert.equal(await page.evaluate(() => PL_TEST_DB._db.fields.find(f => f.label === 'קומה').hidden), true);
  const withFloor = await page.evaluate(() => { const f = PL_TEST_DB._db.fields.find(x => x.label === 'קומה'); const d = PL_TEST_DB._db.lead.find(x => x.custom?.[f.key] != null); return { id: d.id, key: f.key }; });
  await page.goto(BASE + '#/m/lead/' + withFloor.id + '/edit'); await page.waitForSelector('#deal-form');
  assert.equal(await page.locator('[data-field=height_m] .affix span').innerText(), 'מטר');
  await fill('#height_m', '8'); await page.click('#save'); await page.waitForSelector('.card-head');
  assert.equal(await page.evaluate((w) => PL_TEST_DB._db.lead.find(x => x.id === w.id).custom[w.key], withFloor), 3);
  ok('"הסרת השדה" removes an added field from the form (saved values stay)');
  await page.goto(BASE + '#/');

  /* owners: rows carry no buttons; "שכפול" is in the card's ⋮ menu */
  await page.goto(BASE + '#/m/owner'); await page.waitForSelector('#rows li.deal-row');
  const ownerRow = page.locator('#rows li.deal-row').first();
  const oName = await ownerRow.locator('.name').innerText();
  assert.equal(await page.locator('#rows li.deal-row button').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot('11-owner-rows', true);
  await ownerRow.locator('a').first().click(); await page.waitForSelector('#card-menu');
  await cardMenu('שכפול');
  await page.waitForSelector('#deal-form');
  assert.equal(await text('.topbar h1'), 'שכפול עסקה');
  assert.equal(await page.inputValue('#name'), oName);
  ok('owners: rows have no buttons; card ⋮ → "שכפול" opens a copy of that property');
  await page.goto(BASE + '#/');

  /* phone normalization unit cases */
  const cases = await page.evaluate(() => ['0501234567', '050-123-4567', '050 123 4567', '+972501234567', '+972-50-123-4567',
    '00972501234567', '972501234567', '(050) 1234567', '0401234567', '05012345', '050123456789', 'abc'].map(Phone.normalize));
  assert.deepEqual(cases, ['050-1234567', '050-1234567', '050-1234567', '050-1234567', '050-1234567', '050-1234567', '050-1234567', '050-1234567', null, null, null, null]);
  ok('phone tests: valid, spaces, dashes, brackets, +972, 00972, 972; invalid rejected');

  assert.ok(geoCalls <= 4, 'nominatim calls: ' + geoCalls);
  ok(`geocoding: ${photonCalls} Photon searches, ${geoCalls} Nominatim requests (map-tap reverse only)`);

  /* desktop layout: side nav */
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(BASE + '#/m/owner'); await page.waitForSelector('#rows');
  assert.equal(await page.isVisible('.side-nav'), true);
  assert.equal(await page.isVisible('.bottom-nav'), false);
  assert.equal(await page.locator('.side-nav a[aria-current=page]').innerText(), 'לקוחות');
  assert.equal(await page.isVisible('.add-btn'), true); assert.equal(await page.isVisible('.ms-account'), false);
  ok('desktop: right side menu ("לקוחות" active), no bottom bar, "+ בעלים" next to the tabs');
  await page.click('.add-btn'); await page.waitForSelector('#deal-form');
  const sv = await page.locator('#save').boundingBox(), fm = await page.locator('#deal-form section.form-section').first().boundingBox(), sn = await page.locator('.side-nav').boundingBox();
  assert.ok(Math.abs((sv.x + sv.width / 2) - (fm.x + fm.width / 2)) < 4, `save centre ${sv.x + sv.width / 2} vs form centre ${fm.x + fm.width / 2}`);
  assert.ok(sv.x + sv.width <= sn.x, 'save bar must not run under the side menu');
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })); await page.waitForTimeout(300);
  const lastSec = await page.locator('#deal-form section.form-section').last().boundingBox(), bar = await page.locator('.sticky-save').boundingBox();
  const scr = await page.evaluate(() => [scrollY, innerHeight, document.documentElement.scrollHeight]);
  assert.ok(lastSec.y + lastSec.height <= bar.y + 1, `last form section hidden behind the save bar: section bottom ${lastSec.y + lastSec.height}, bar top ${bar.y}, scroll ${scr}`);
  await shot('10-desktop-form');
  ok('desktop form: "שמירה" centred under the form, not under the side menu, last section not hidden');
  await shot('09-desktop-list');

  assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
  ok('no JS errors in the console');
  console.log(`\nE2E passed: ${pass}`);
} catch (e) {
  console.error('\n✗ FAILED:', e.message);
  if (shots) await page.screenshot({ path: SHOTS + 'failure.png', fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close(); server.close();
}
