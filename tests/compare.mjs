// End-to-end test of the Comparar tab on the local fixture: tests/fixture/copia.html is index.html with known changes
// (h1 48→44px, button padding/radius/transition, card padding 20→32px, paragraph «c» removed).
// usage: node tests/compare.mjs   (outputs in tests/out/)
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
const EXT = fileURLToPath(new URL('..', import.meta.url));
const FIX = fileURLToPath(new URL('./fixture', import.meta.url));
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });
const servers = [spawn('python3', ['-m', 'http.server', '8791', '-d', FIX], { stdio: 'ignore' }), spawn('python3', ['-m', 'http.server', '8792', '-d', `${FIX}/cdn`], { stdio: 'ignore' })];
await new Promise((r) => setTimeout(r, 800));
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1300, height: 900 }, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
const ORIG = 'http://127.0.0.1:8791/index.html';
const out = { errors: [], checks: {} };
const check = (name, ok) => (out.checks[name] = ok ? 'ok' : 'FALLA');
try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  const site = await ctx.newPage();
  await site.goto(ORIG);
  const panel = await ctx.newPage();
  panel.on('pageerror', (e) => out.errors.push('panel: ' + e.message));
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html`);
  const tabId = await panel.evaluate(async () => (await chrome.tabs.query({ url: 'http://127.0.0.1:8791/*' }))[0].id);
  // two sizes to keep it short: Móvil 375 and Escritorio 1440
  await panel.evaluate(() => chrome.storage.local.set({ respSizes: [{ id: 'mobile', w: '375', on: true }, { id: 'tablet', w: '768', on: false }, { id: 'desktop', w: '1440', on: true }, { id: 'wide', w: '1920', on: false }, { id: 'custom', w: '', on: false }] }));
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`);
  await panel.click('#tabs [data-tab=compare]');
  await panel.waitForTimeout(400);
  const tabsBefore = (await panel.evaluate(() => chrome.tabs.query({}))).length;
  out.origDefault = await panel.inputValue('#cmpOrig');

  const run = async (copy) => {
    await panel.fill('#cmpCopy', copy);
    out.button = await panel.textContent('[data-act="cmp-run"]');
    await panel.click('[data-act="cmp-run"]');
    await panel.waitForFunction(() => window.__xcr.cmp.running, null, { timeout: 10000 });
    const t0 = Date.now();
    await panel.waitForFunction(() => !window.__xcr.cmp.running, null, { timeout: 300000 });
    const r = await panel.evaluate(() => {
      const { run } = window.__xcr.cmp;
      return run && { id: run.id, avg: run.avg, results: run.results.map((r) => ({ width: r.width, error: r.error, score: r.score, elements: r.elements?.map((e) => `${e.tag} «${e.text}»: ${e.diffs.map((d) => `${d.prop} ${d.a} → ${d.b}`).join(' | ')}`), missing: r.missing?.map((e) => e.text), extra: r.extra?.map((e) => e.text) })) };
    });
    return { ...r, ms: Date.now() - t0, status: await panel.textContent('#status') };
  };

  out.copy = await run('http://127.0.0.1:8791/copia.html');
  await panel.screenshot({ path: OUT + 'compare.png', fullPage: true });
  const all = (out.copy.results || []).flatMap((r) => r.elements || []).join('\n');
  check('h1 44px', /h1 «Hola animaciones».*tamaño de letra 48px → 44px/.test(all));
  check('botón radio', /«Botón».*radio de las esquinas 999px → 8px/.test(all));
  check('botón padding', /«Botón».*padding 12px 20px 12px 20px → 10px 18px 10px 18px/.test(all));
  check('botón transición', /«Botón».*transición \(hover\).* → none/.test(all));
  check('card padding', /«Card con hover».*padding 20px 20px 20px 20px → 32px 32px 32px 32px/.test(all));
  check('falta «c»', out.copy.results?.every((r) => r.missing?.includes('c')));
  check('parecido < 100%', out.copy.avg < 0.99);

  // full report page
  const rep = await ctx.newPage();
  rep.on('pageerror', (e) => out.errors.push('report: ' + e.message));
  await rep.goto(`chrome-extension://${extId}/sidepanel/report.html?id=${out.copy.id}`);
  await rep.waitForTimeout(800);
  out.report = await rep.evaluate(() => ({ sections: document.querySelectorAll('section').length, imgs: [...document.images].length, broken: [...document.images].filter((i) => !i.naturalWidth).length, big: document.querySelector('.big')?.textContent }));
  await rep.click('section .seg button[data-v="slider"]');
  out.report.slider = await rep.evaluate(() => getComputedStyle(document.querySelector('section .v-slider')).display);
  await rep.screenshot({ path: OUT + 'compare-report.png' });
  check('informe', out.report.sections === 2 && out.report.imgs === 10 && !out.report.broken && out.report.slider === 'block');
  await rep.close();

  // ZIP and Markdown
  out.zip = await panel.evaluate(async () => {
    const m = await import('/lib/compare.js');
    const { run, images } = window.__xcr.cmp;
    const blob = await m.compareZip(run, images);
    return { bytes: blob.size, md: m.diffMarkdown(run).split('\n').slice(0, 6).join(' / ') };
  });
  check('zip', out.zip.bytes > 20000);

  // the original against itself
  out.self = await run(ORIG);
  check('consigo mismo 100%', out.self.avg > 0.995 && out.self.results.every((r) => !r.error && !r.elements.length && !r.missing.length && !r.extra.length));

  // saved: the list survives reopening the panel
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`);
  await panel.click('#tabs [data-tab=compare]');
  await panel.waitForFunction(() => window.__xcr.cmp.list && window.__xcr.cmp.run, null, { timeout: 5000 });
  out.saved = await panel.evaluate(() => ({ n: window.__xcr.cmp.list.length, shown: window.__xcr.cmp.run.id }));
  check('guardadas', out.saved.n === 2 && out.saved.shown === out.self.id);
  out.tabsAfter = (await panel.evaluate(() => chrome.tabs.query({}))).map((t) => t.url.replace(/chrome-extension:\/\/[a-z]+/, 'ext'));
  check('pestaña de trabajo cerrada', out.tabsAfter.length === tabsBefore);
} catch (e) {
  out.fatal = String(e.stack || e).slice(0, 1200);
} finally {
  await ctx.close();
  servers.forEach((s) => s.kill());
}
console.log(JSON.stringify(out, null, 1));
process.exitCode = out.fatal || out.errors.length || Object.values(out.checks).includes('FALLA') ? 1 : 0;
