// Headless QA (032): new leads from a campaign in "היום", the bell and the card, at phone size (invented data). Usage: node app-campaign.test.mjs [--shots]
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
await ctx.addInitScript(() => { const db = PL_TEST_DB._db, fb = db.options.find(o => o.value === 'פייסבוק').id;
  const add = (i, name, phone, at, x) => { const cid = `44444444-0000-4000-8000-00000000000${i}`, did = `44444444-0000-4000-8000-00000000001${i}`;
    db.contacts.push({ id: cid, phone, name, entity_type: 'private', email: null, lead_source_id: fb, created_at: at });
    db.lead.push({ id: did, contact_id: cid, is_draft: true, lead_date: at.slice(0, 10), status: 'active', closed_at: null, custom: {}, category_ids: [], need_ids: [], purpose_ids: [], photos: [], notes: x.notes || null, created_at: at });
    (db.campaigns ||= []).push({ id: `44444444-0000-4000-8000-00000000002${i}`, contact_id: cid, lead_deal_id: did, campaign: 'מחסנים בדרום', form_name: 'השארת פרטים', phone_raw: phone, review: null, received_at: at, ...x });
    db.notifications.push({ id: `44444444-0000-4000-8000-00000000003${i}`, type: 'campaign_lead', title: 'ליד חדש מפייסבוק: ' + name, body: 'מחסנים בדרום', link: '#/m/lead/' + did, created_at: at, read_at: null }); };
  const t = new Date().toISOString();
  add(1, 'נועם דוגמה', '050-1230001', t, { notes: 'מה התקציב שלך? עד 10,000 ₪\nעיר: אשקלון' }); add(2, 'טל לבדיקה', null, t, { phone_raw: '<b>05212', review: 'invalid' }); });
const page = await ctx.newPage(); { const d = new Date(); while ([5, 6].includes(d.getDay())) d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); await ctx.clock.setFixedTime(d); } const errors = [];
page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
let pass = 0; const ok = (n) => { pass++; console.log('  ✓', n); };
const shot = async (n) => { if (SHOTS) await page.screenshot({ path: fileURLToPath(new URL(`./screens/cl-${n}.png`, import.meta.url)) }); };
const err = (id) => page.textContent(`#${id}-err`), fill = async (s, v) => { await page.fill(s, v); await page.locator(s).blur(); };
const open = async (h, sel) => { await page.evaluate((h) => { location.hash = h; }, h); await page.waitForSelector(sel); };
const byName = (n) => page.evaluate((n) => PL_TEST_DB._db.contacts.filter(c => c.name === n), n);
const save = async () => { await page.click('#save'); await page.waitForSelector('.card-head'); };
const login = async (p = page) => { await p.goto(BASE); await p.fill('#email', 'qa@prime.test'); await p.fill('#password', 'qa-pass-1234'); await p.click('button[type=submit]'); await p.waitForSelector('.td-tabs'); };
const rows = () => page.locator('.td-row'), kinds = () => page.evaluate(() => tdRows.filter(r => r.kind !== 'nocontact').map(r => r.kind));
const left = (n) => page.waitForFunction((n) => tdRows.filter(r => r.kind === 'newlead').length === n, n);
const hash = async (h, sel) => { await page.evaluate((h) => { location.hash = h; }, h); await page.waitForSelector(sel); };
try {
  await login(); await page.waitForSelector('.td-row');
  assert.deepEqual((await kinds()).slice(0, 2), ['newlead', 'newlead'], 'at the top, above late rows'); assert.equal((await kinds()).filter(k => k === 'newlead').length, 2);
  const a = rows().filter({ hasText: 'נועם דוגמה' }), b = rows().filter({ hasText: 'טל לבדיקה' });
  assert.match(await a.innerText(), /ליד חדש[\s\S]*מפייסבוק: מחסנים בדרום/); assert.doesNotMatch(await a.innerText(), /לבדוק/); assert.match(await b.innerText(), /לבדוק טלפון/); assert.equal(await b.locator('a.td-mini').count(), 0);
  const wa = decodeURIComponent(await a.locator('a[data-ret=wa]').getAttribute('href')); assert.match(wa, /היי נועם, קיבלתי את הפנייה שלך מהמודעה/); await shot('today'); ok('two new leads at the top of "משימות": the campaign, "לבדוק טלפון", a ready WhatsApp');
  await b.locator('a.td-who').click(); await page.waitForSelector('.card-head'); const note = await page.innerText('.draft-note'); assert.match(note, /הגיע מקמפיין בפייסבוק/); assert.match(note, /לבדוק טלפון\s*: הוקלד\s+<b>05212/); assert.equal(await page.getAttribute('[data-ctab=info]', 'aria-selected'), 'true'); await shot('review');
  await hash('#/m/lead/44444444-0000-4000-8000-000000000011', '.card-head h2:text-is("נועם דוגמה")'); const t = await page.innerText('.content');
  assert.match(t, /קמפיין\s*מחסנים בדרום · טופס: השארת פרטים/); assert.match(t, /מה התקציב שלך\? עד 10,000/); assert.match(t, /פייסבוק/); assert.doesNotMatch(t, /לבדוק טלפון/); await shot('card'); ok('the card: where it came from, the campaign, the answers, what was typed as a phone (as text, not HTML)');
  await hash('#/notifications', '.notif-list'); assert.equal(await page.locator('.notif-list li', { hasText: 'ליד חדש מפייסבוק' }).count(), 2); await shot('bell');
  await page.locator('.notif-list a', { hasText: 'נועם' }).click(); await page.waitForSelector('.card-head'); assert.equal(await page.getAttribute('[data-ctab=info]', 'aria-selected'), 'true', 'opens on the details, not on "חתימות"'); ok('the bell opens the lead');
  await hash('#/', '.td-row'); await a.locator('[data-later]').click(); await page.click('#later-form button[type=submit]'); await left(1);
  await page.locator('button:text-is("ביטול"):visible').first().click(); await left(2);
  await a.locator('.tick').click(); await page.click('.td-bulk[data-bulk=tasks]'); await left(1); assert.equal(await page.evaluate(() => PL_TEST_DB._db.contactCalls.at(-1).text), 'ליד חדש');
  ok('"אחר כך" with undo; ✓ closes the row and writes the call log'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const old = await ctx.newPage(); await old.addInitScript(() => { window.PL_TEST_NO_032 = true; }); await login(old); assert.equal(await old.evaluate(() => tdRows.some(r => r.kind === 'newlead') || S.data.partial.includes('campaigns')), false); ok('before SQL 032 runs the app works as usual');
  assert.deepEqual(errors, []); ok('no console errors'); console.log(`\nCampaign app tests passed: ${pass}`);
} catch (e) { console.error('\n✗ FAILED:', e.message, errors); process.exitCode = 1; await shot('failed'); }
finally { await browser.close(); server.close(); }
