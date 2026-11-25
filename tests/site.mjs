// End-to-end test of the multi-page crawl (Sitio tab) and the history on the local fixture.
// usage: node tests/site.mjs   (outputs in tests/out/)
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
const EXT = fileURLToPath(new URL('..', import.meta.url));
const FIX = fileURLToPath(new URL('./fixture', import.meta.url));
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });
const servers = [spawn('python3', ['-m', 'http.server', '8791', '-d', FIX], { stdio: 'ignore' }), spawn('python3', ['-m', 'http.server', '8792', '-d', `${FIX}/cdn`], { stdio: 'ignore' })];
await new Promise(r => setTimeout(r, 800));
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1300, height: 900 }, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
const out = { errors: [] };
try {
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  const site = await ctx.newPage(); await site.goto('http://127.0.0.1:8791/index.html'); await site.waitForTimeout(1200);
  const panel = await ctx.newPage();
  panel.on('pageerror', e => out.errors.push('panel: ' + e.message));
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html`);
  const tabId = await panel.evaluate(async () => (await chrome.tabs.query({ url: 'http://127.0.0.1:8791/*' }))[0].id);
  await panel.setViewportSize({ width: 400, height: 900 });
  const P = `chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`;
  await panel.goto(P);
  await panel.click('#tabs [data-tab=site]');
  await panel.click('[data-act="site-discover"]');
  await panel.waitForFunction(() => window.__xcr.crawl.pages, null, { timeout: 30000 });
  out.pages = await panel.evaluate(() => window.__xcr.crawl.pages.map(p => `${p.main ? '★' : ' '}${p.unsafe ? '⚠' : ' '} ${p.path} [${p.sources}] "${p.label}"`));
  await panel.screenshot({ path: OUT + 'site-list.png', fullPage: true });
  // also check post-2 (sitemap only)
  await panel.check('input[data-url$="post-2.html"]');
  await panel.click('[data-act="site-run"]');
  const t0 = Date.now();
  await panel.waitForFunction(() => !window.__xcr.crawl.running && window.__xcr.crawl.results.length && window.__xcr.crawl.results.every(r => /ok|error|omitida/.test(r.status)), null, { timeout: 300000 });
  out.crawlMs = Date.now() - t0;
  out.status = await panel.textContent('#status');
  out.results = await panel.evaluate(() => window.__xcr.crawl.results.map(r => `${r.status} ${r.url} ${r.msg || ''} ${r.stats ? r.stats.files + 'f ' + r.stats.anims + 'a' : ''}`));
  out.deepAfter = await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'scraper:deep-get' }));
  out.tabsAfter = (await panel.evaluate(() => chrome.tabs.query({}))).map(t => t.url);
  await panel.screenshot({ path: OUT + 'site-done.png', fullPage: true });
  const z = await panel.evaluate(async () => { const { blob } = await window.__xcr.buildSiteZip('current', { withAssets: false }); return Array.from(new Uint8Array(await blob.arrayBuffer())); });
  fs.writeFileSync(OUT + 'site.zip', Buffer.from(z)); out.zipBytes = z.length;
  // reopen panel: history persists
  await panel.goto(P); await panel.waitForTimeout(500);
  await panel.click('#tabs [data-tab=history]'); await panel.waitForTimeout(800);
  out.history = await panel.evaluate(async () => (await window.__xcr.listEntries()).map(m => `${m.kind} ${m.crawlId ? '(pág)' : ''} ${m.title}`));
  await panel.screenshot({ path: OUT + 'history.png', fullPage: true });
  await panel.click('[data-act="h-pages"]'); await panel.waitForTimeout(300);
  await panel.click('[data-act="h-open"]'); await panel.waitForTimeout(800);
  out.viewing = await panel.evaluate(() => ({ from: !!window.__xcr.S.fromHistory, title: window.__xcr.S.data?.meta.title, banner: !!document.querySelector('.hist-banner') }));
  await panel.screenshot({ path: OUT + 'history-view.png' });
  await panel.click('[data-act="leave-history"]');
  out.left = await panel.evaluate(() => !window.__xcr.S.fromHistory);
} catch (e) { out.fatal = String(e.stack || e).slice(0, 1200); }
finally { await ctx.close(); servers.forEach(s => s.kill()); }
console.log(JSON.stringify(out, null, 1));
