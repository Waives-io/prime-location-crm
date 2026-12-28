// Headless QA (031): a client with only a landline is saved, at phone size. Usage: node app-landline.test.mjs [--shots]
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
const page = await ctx.newPage(); const errors = [];
page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
let pass = 0; const ok = (n) => { pass++; console.log('  ✓', n); };
const shot = async (n) => { if (SHOTS) await page.screenshot({ path: fileURLToPath(new URL(`./screens/ll-${n}.png`, import.meta.url)) }); };
const err = (id) => page.textContent(`#${id}-err`), fill = async (s, v) => { await page.fill(s, v); await page.locator(s).blur(); };
const open = async (h, sel) => { await page.evaluate((h) => { location.hash = h; }, h); await page.waitForSelector(sel); };
const byName = (n) => page.evaluate((n) => PL_TEST_DB._db.contacts.filter(c => c.name === n), n);
const save = async () => { await page.click('#save'); await page.waitForSelector('.card-head'); };
try {
  await page.goto(BASE); await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234'); await page.click('button[type=submit]'); await page.waitForSelector('.td-tabs');
  await open('#/m/lead/new', '#deal-form');
  await fill('#name', 'מוקד החברה'); await page.click('#save'); assert.match(await err('phone'), /יש למלא נייד, או "טלפון נוסף"/);
  await fill('#phone', '03-5551234'); assert.match(await err('phone'), /זה לא מספר נייד/);
  await fill('#phone', ''); await fill('#phone2', '052-7770001'); assert.match(await err('phone'), /הוא נייד/); assert.equal(await page.isVisible('#nomob-note'), false); await shot('mobile-in-2');
  await fill('#phone2', '035551234'); assert.equal(await page.inputValue('#phone2'), '03-5551234'); assert.equal(await err('phone'), '');
  assert.equal(await page.isVisible('#nomob-note'), true); assert.equal(await page.isVisible('[data-field=phone] .req'), false); await shot('form');
  ok('messages: nothing filled, a landline in the mobile field, a mobile in the extra field; a landline alone is fine');
  await save(); let c = await byName('מוקד החברה'); assert.equal(c.length, 1); assert.deepEqual([c[0].phone, c[0].phone2], [null, '03-5551234']);
  assert.match(await page.textContent('.card-head'), /חסר נייד/); assert.equal(await page.locator('.card-head .ico-btn.wa').count(), 0); await shot('card');
  ok('a lead with a landline only is saved, the card says "חסר נייד"');
  const id = c[0].id; await page.click('.card-head .add-mob'); await page.waitForSelector('#deal-form'); await fill('#phone', '052-7770002'); await save();
  c = await byName('מוקד החברה'); assert.deepEqual([c.length, c[0].id, c[0].phone, c[0].phone2], [1, id, '052-7770002', '03-5551234']); ok('a mobile added later goes to the same client');
  await open(page.url().split('#')[1] + '/edit', '#deal-form'); await fill('#phone', ''); await save(); c = await byName('מוקד החברה'); assert.deepEqual([c.length, c[0].id, c[0].phone], [1, id, null]); await open(page.url().split('#')[1] + '/edit', '#deal-form'); await fill('#phone2', ''); await page.click('#save'); assert.match(await err('phone'), /יש למלא נייד/); await fill('#phone2', '03-5551234'); await save(); ok('taking the mobile off keeps the same client; both phones cannot be erased');
  await open('#/m/owner/new', '#deal-form'); await fill('#phone2', '03-5551234'); await page.waitForSelector('#phone2-note:not([hidden])'); assert.match(await page.textContent('#phone2-note'), /כבר רשום אצל מוקד החברה/); await shot('same');
  await fill('#name', 'עובד אחר'); await save(); assert.equal((await byName('עובד אחר')).length, 1); assert.equal((await byName('מוקד החברה')).length, 1); ok('an owner on the same office line: a note, and a separate client');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); assert.deepEqual(errors, []); ok('no console errors');
  console.log(`\nLandline app tests passed: ${pass}`);
} catch (e) { console.error('\n✗ FAILED:', e.message, errors); process.exitCode = 1; await shot('failed'); }
finally { await browser.close(); server.close(); }
