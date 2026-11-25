// End-to-end test of a single-page capture on the local fixture: capture, tabs, recording, inspector, ZIP.
// usage: node tests/capture.mjs [basic|deep] [dbg]   (outputs in tests/out/)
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
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1200, height: 900 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
const out = { errors: [] };
try {
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  const site = await ctx.newPage();
  site.on('pageerror', e => out.errors.push('site: ' + e.message));
  await site.goto('http://127.0.0.1:8791/index.html'); await site.waitForTimeout(1500);
  const panel = await ctx.newPage();
  panel.on('pageerror', e => out.errors.push('panel: ' + e.message));
  panel.on('console', m => m.type() === 'error' && out.errors.push('panel console: ' + m.text()));
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html`);
  const tabId = await panel.evaluate(async () => (await chrome.tabs.query({ url: 'http://127.0.0.1:8791/*' }))[0].id);
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`);
  await panel.waitForTimeout(500);
  const mode = process.argv[2] || 'basic';
  if (mode === 'deep') {
    await panel.evaluate(() => { const c = document.querySelector('#optDeep'); c.checked = true; c.dispatchEvent(new Event('change')); }); await site.waitForTimeout(3000);
  }
  if (process.argv[3] === 'dbg') { await panel.evaluate(() => { document.querySelector('#optDebugger').checked = true; }); }
  await panel.click('#btnCapture');
  await panel.waitForFunction(() => !document.querySelector('#btnCapture').disabled && /Listo|Error/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
  out.status = await panel.textContent('#status');
  await panel.screenshot({ path: OUT + `shot-summary-${mode}.png`, fullPage: true });
  const S = await panel.evaluate(() => { const S = window.__xcr.S; return {
    libs: S.data.libraries.map(l => l.name + ' ' + l.version),
    files: S.code.files.map(f => `${f.kind} ${f.from} ${f.path} ${f.size}`),
    sources: S.code.sources.map(s => s.path),
    sections: S.anim.sections.map(s => `${s.id}: ${s.items.length}`),
    keyframes: S.data.animations.keyframes.map(k => k.name + ' @' + k.source),
    running: S.data.animations.running.map(a => `${a.type} ${a.name} ${a.target}`),
    gsap: S.data.animations.libraryData.gsap?.tweens.length,
    hooks: S.data.animations.hooks && { shaders: S.data.animations.hooks.shaders.length, waapi: S.data.animations.hooks.waapi.length, gsap: S.data.animations.hooks.gsap.length },
    fontFaces: S.data.design.fontFaces.map(f => f.family), roles: S.ds.roles, colors: S.data.design.colors.length,
    errors: S.code.errors }; });
  Object.assign(out, S);
  for (const t of ['anim', 'code', 'design', 'assets']) { await panel.click(`#tabs [data-tab=${t}]`); await panel.waitForTimeout(300); await panel.screenshot({ path: OUT + `shot-${t}-${mode}.png`, fullPage: true }); }
  // open first item in anim
  await panel.click('#tabs [data-tab=anim]'); await panel.click('.item-head >> nth=0'); await panel.screenshot({ path: OUT + `shot-anim-open-${mode}.png` });
  // recording
  await panel.click('#btnRecord'); await panel.waitForTimeout(2200); await panel.click('#btnRecord'); await panel.waitForTimeout(800);
  out.recording = await panel.evaluate(() => { const r = window.__xcr.S.recording; return r && { anims: r.animations.length, tracks: r.tracks.map(t => t.selector + ':' + t.samples.length), classes: r.classChanges.length, events: r.events.length }; });
  out.recSection = await panel.evaluate(() => window.__xcr.S.anim.sections.find(s => s.id === 'recording')?.items.map(i => i.title));
  await panel.screenshot({ path: OUT + `shot-recording-${mode}.png`, fullPage: true });
  // inspector
  await panel.click('#btnInspect'); await site.bringToFront(); await site.waitForTimeout(300);
  const box = await site.locator('.card').boundingBox();
  await site.mouse.move(box.x + 30, box.y + 10); await site.waitForTimeout(200);
  await site.screenshot({ path: OUT + `shot-site-inspect-${mode}.png` });
  await site.mouse.click(box.x + 30, box.y + 10); await site.waitForTimeout(800);
  out.pick = await panel.evaluate(() => { const p = window.__xcr.S.picks[0]; return p && { label: p.label, rules: p.rules.length, states: p.stateRules, kf: p.keyframes.length, fonts: p.fontFaces.length, anims: p.animations.length, compLen: p.component.length }; });
  await panel.bringToFront(); await panel.screenshot({ path: OUT + `shot-inspect-${mode}.png`, fullPage: true });
  // zip
  const zipInfo = await panel.evaluate(async () => { const b = await window.__xcr.buildZip({ withAssets: true }); const buf = new Uint8Array(await b.arrayBuffer()); return { size: b.size, b64: btoa(String.fromCharCode(...buf.slice(0, 0))), data: Array.from(buf) }; });
  fs.writeFileSync(`${OUT}out-${mode}.zip`, Buffer.from(zipInfo.data)); out.zipSize = zipInfo.size;
} catch (e) { out.fatal = String(e.stack || e); }
finally { await ctx.close(); servers.forEach(s => s.kill()); }
fs.writeFileSync(OUT + 'out.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1).slice(0, 9000));
