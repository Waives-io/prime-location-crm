// Headless QA: on a phone WhatsApp opens straight in the app (whatsapp://send), with no browser tab in between;
// on a computer it is WhatsApp's page in a new tab.
// Usage: node app-wa.test.mjs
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
let pass = 0;
const ok = (n) => { pass++; console.log('  ✓', n); };

async function open(ctxOpts) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...ctxOpts });
  await ctx.addInitScript(() => { window.PL_APP = { govmapToken: '' }; });
  await ctx.addInitScript({ path: fileURLToPath(new URL('./local-db.js', import.meta.url)) });
  await ctx.route('https://api.whatsapp.com/**', r => r.fulfill({ contentType: 'text/html', body: '<p>wa</p>' }));
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE + '#/m/lead');
  await page.fill('#email', 'qa@prime.test'); await page.fill('#password', 'qa-pass-1234');
  await page.click('button[type=submit]'); await page.waitForSelector('.deal-row a');
  await page.click('.deal-row a'); await page.waitForSelector('.card-phone a.wa');
  return { ctx, page, errors };
}

try {
  // ── computer: WhatsApp's page in a new tab (not wa.me, which breaks emoji) ──
  {
    const { ctx, page, errors } = await open({});
    assert.match(await page.getAttribute('.card-phone a.wa', 'href'), /^https:\/\/api\.whatsapp\.com\/send\/\?phone=972\d+$/, 'the address that keeps emoji');
    const [pop] = await Promise.all([page.waitForEvent('popup'), page.click('.card-phone a.wa')]);
    await pop.waitForURL(/api\.whatsapp\.com\/send\/\?phone=972/);
    assert.deepEqual(errors, []);
    ok('computer: api.whatsapp.com in a new tab');
    await ctx.close();
  }
  // ── phone: straight into the app ──
  {
    const { ctx, page, errors } = await open({ userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36', hasTouch: true, isMobile: true });
    assert.equal(await page.evaluate(() => waApp(waHref('054-1110001', 'היי & שלום 😊'))),
      'whatsapp://send?phone=972541110001&text=' + encodeURIComponent('היי & שלום 😊'));
    let popped = false; ctx.on('page', () => { popped = true; });
    await page.click('.card-phone a.wa'); await page.waitForTimeout(600);
    assert.equal(popped, false, 'no browser tab on a phone');
    assert.deepEqual(errors, []);
    ok('phone: whatsapp://send?phone=…&text=… with no tab in between');
    await ctx.close();
  }
  console.log(`\nWhatsApp open tests passed: ${pass}`);
} catch (e) { console.error('\n✗ FAILED:', e.message); process.exitCode = 1; }
finally { await browser.close(); server.close(); }
