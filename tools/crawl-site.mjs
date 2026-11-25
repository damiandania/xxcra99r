// Full-site crawl with the XXCRA99R extension in headless Playwright Chromium; writes the site ZIP.
// usage: node tools/crawl-site.mjs <url> <out.zip> [/path,/other]   (env NORESP=1 skips responsive)
import { chromium } from 'playwright';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EXT = fileURLToPath(new URL('..', import.meta.url));
const URL_ = process.argv[2];
const OUT = process.argv[3];
if (!URL_ || !OUT) { console.error('usage: node tools/crawl-site.mjs <url> <out.zip> [/path,/other]'); process.exit(1); }
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1440, height: 900 }, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
const out = { errors: [] };
try {
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  const site = await ctx.newPage(); await site.goto(URL_, { waitUntil: 'load', timeout: 60000 }); await site.waitForTimeout(2500);
  const panel = await ctx.newPage(); panel.on('pageerror', (e) => out.errors.push(e.message));
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html`);
  const tabId = await panel.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url.startsWith(u))?.id, URL_);
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`);
  await panel.click('#tabs [data-tab=site]');
  await panel.click('[data-act="site-discover"]');
  await panel.waitForFunction(() => window.__xcr.crawl.pages && !window.__xcr.crawl.discovering, null, { timeout: 90000 });
  log('discover:', await panel.textContent('#status'));
  const pages = await panel.evaluate(() => window.__xcr.crawl.pages.map((p) => ({ url: p.url, path: p.path, unsafe: p.unsafe, sources: p.sources })));
  const only = process.argv[4] ? process.argv[4].split(',') : null;
  const pick = pages.filter((p) => !p.unsafe && !/\/404$/.test(p.path) && (!only || only.includes(p.path))).slice(0, 60).map((p) => p.url);
  log(`pages found ${pages.length}, crawling ${pick.length}:`);
  pages.forEach((p) => log(`  ${pick.includes(p.url) ? '✓' : '·'} ${p.path} [${p.sources}]${p.unsafe ? ' UNSAFE' : ''}`));
  await panel.evaluate((urls) => { window.__xcr.crawl.checked = new Set(urls); }, pick);
  for (const id of ['siteDbg', 'siteDeep', 'siteRec', 'siteHover', ...(process.env.NORESP ? [] : ['siteResp'])]) await panel.check('#' + id);
  await panel.click('[data-act="site-run"]');
  const t0 = Date.now();
  let last = '';
  while (true) {
    const st = await panel.evaluate(() => ({ running: window.__xcr.crawl.running, status: document.querySelector('#status').textContent, done: window.__xcr.crawl.results.filter((r) => /ok|error|omitida/.test(r.status)).length, n: window.__xcr.crawl.results.length }));
    const line = `${st.done}/${st.n} ${st.status}`;
    if (line !== last) { log(line); last = line; }
    if (!st.running && st.n && st.done === st.n) break;
    if (Date.now() - t0 > 40 * 60000) throw new Error('crawl timeout');
    await panel.waitForTimeout(3000);
  }
  out.crawlSec = Math.round((Date.now() - t0) / 1000);
  out.results = await panel.evaluate(() => window.__xcr.crawl.results.map((r) => `${r.status} ${new URL(r.url).pathname} ${r.msg || ''} ${r.stats ? r.stats.files + ' archivos, ' + r.stats.anims + ' anim' : ''}`));
  out.rec = await panel.evaluate(async () => {
    const res = [];
    for (const r of window.__xcr.crawl.results) {
      const s = r.historyId && (await window.__xcr.getSession?.(r.historyId));
      const rec = s?.recording;
      if (rec) res.push(`${new URL(r.url).pathname}: ${Math.round(rec.duration / 1000)}s, ${rec.animations.length} anims, ${rec.tracks.length} tracks, ${rec.classChanges.length} class, ${rec.events.length} events, transitions=${rec.animations.filter((a) => a.type === 'CSSTransition').length}`);
    }
    return res;
  });
  log('building site zip (with assets)…');
  const size = await panel.evaluate(async () => { const { blob } = await window.__xcr.buildSiteZip('current', { withAssets: true }); window.__siteBlob = blob; return blob.size; });
  const fd = fs.openSync(OUT, 'w');
  const CH = 8 * 1024 * 1024;
  for (let o = 0; o < size; o += CH) {
    const b64 = await panel.evaluate(async ({ o, n }) => {
      const buf = new Uint8Array(await window.__siteBlob.slice(o, o + n).arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return btoa(s);
    }, { o, n: CH });
    fs.writeSync(fd, Buffer.from(b64, 'base64'));
  }
  fs.closeSync(fd);
  out.zipBytes = size;
  await panel.screenshot({ path: OUT.replace(/\.zip$/, '') + '-panel.png', fullPage: true });
} catch (e) { out.fatal = String(e.stack || e).slice(0, 1500); }
finally { await ctx.close(); }
console.log(JSON.stringify(out, null, 1));
