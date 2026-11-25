// End-to-end test of the Responsive tab: the 5 sizes (switches, widths, CSS breakpoints → Personalizado), capture and persistence.
// usage: node tests/responsive.mjs [url]   (default: the local fixture; outputs in tests/out/)
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const EXT = fileURLToPath(new URL('..', import.meta.url));
const FIX = fileURLToPath(new URL('./fixture', import.meta.url));
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });
const URL_ = process.argv[2] || 'http://127.0.0.1:8791/index.html';
const servers = URL_.includes('127.0.0.1') ? [spawn('python3', ['-m', 'http.server', '8791', '-d', FIX], { stdio: 'ignore' }), spawn('python3', ['-m', 'http.server', '8792', '-d', `${FIX}/cdn`], { stdio: 'ignore' })] : [];
await new Promise((r) => setTimeout(r, 800));
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1440, height: 900 }, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
const out = { errors: [] };
try {
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  const site = await ctx.newPage(); await site.goto(URL_, { waitUntil: 'load', timeout: 60000 }); await site.waitForTimeout(2000);
  const panel = await ctx.newPage(); panel.on('pageerror', (e) => out.errors.push(e.message));
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html`);
  const tabId = await panel.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url.startsWith(u.slice(0, 22)))?.id, URL_);
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`);
  await panel.click('#btnCapture');
  await panel.waitForFunction(() => window.__xcr.S.data && !document.querySelector('#btnCapture').disabled, null, { timeout: 120000 });
  await panel.click('#tabs [data-tab=responsive]');
  await panel.waitForTimeout(300);
  out.btn0 = await panel.textContent('[data-act="resp-run"]');
  await panel.screenshot({ path: OUT + 'resp-1-default.png', clip: { x: 0, y: 0, width: 400, height: 720 } });
  // turn off wide + desktop, add a breakpoint chip to custom, type in custom
  await panel.click('#rsw-wide');
  await panel.click('#rsw-desktop');
  const chip = await panel.$('[data-act="resp-add"]');
  out.chip = chip ? await chip.getAttribute('data-px') : null;
  if (chip) await chip.click();
  await panel.waitForTimeout(200);
  out.btn1 = await panel.textContent('[data-act="resp-run"]');
  out.stored = await panel.evaluate(async () => (await chrome.storage.local.get('respSizes')).respSizes);
  // bad width on mobile → reverts to 375
  await panel.fill('[data-size-w="mobile"]', '12');
  await panel.press('[data-size-w="mobile"]', 'Tab');
  out.mobileAfterBad = await panel.inputValue('[data-size-w="mobile"]');
  await panel.screenshot({ path: OUT + 'resp-2-edited.png', clip: { x: 0, y: 0, width: 400, height: 760 } });
  // run with mobile + tablet + custom
  await panel.click('[data-act="resp-run"]');
  await panel.waitForFunction(() => window.__xcr.S.responsive, null, { timeout: 180000 });
  await panel.waitForTimeout(500);
  out.cards = await panel.$$eval('.resp-cap b', (els) => els.map((e) => e.textContent));
  // reload panel: settings persisted
  await panel.reload(); await panel.click('#tabs [data-tab=responsive]'); await panel.waitForTimeout(400);
  out.afterReload = await panel.$$eval('.rs-row', (rows) => rows.map((r) => `${r.dataset.row}:${r.querySelector('[data-size-w]').value}:${r.querySelector('.switch').checked}`));
  await panel.screenshot({ path: OUT + 'resp-3-results.png', fullPage: false });
} catch (e) { out.fatal = String(e.stack || e).slice(0, 1200); }
finally { await ctx.close(); servers.forEach((p) => p.kill()); }
console.log(JSON.stringify(out, null, 1));
