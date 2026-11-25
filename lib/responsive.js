// Responsive capture: finds the site's breakpoints in its CSS, then emulates each viewport width
// through the DevTools protocol, takes a full-page screenshot and a layout snapshot at each one,
// and works out what changes between sizes (visibility, layout, typography, animations).
import { prettyCss, sleep } from './util.js';

export const DEFAULT_WIDTHS = [375, 768, 1024, 1440];

const toPx = (n, unit) => (unit === 'em' || unit === 'rem' ? Number(n) * 16 : Number(n));

// ------------------------------------------------------------------ breakpoints from CSS
export function detectBreakpoints(cssTexts) {
  const conditions = new Map(); // condition -> { rules, texts[] }
  const values = new Map(); // px -> { count, kinds:Set }
  const containers = new Map();
  const add = (px, kind) => {
    if (!(px >= 240 && px <= 2560)) return;
    px = Math.round(px);
    const e = values.get(px) || { px, count: 0, kinds: new Set() };
    e.count++;
    e.kinds.add(kind);
    values.set(px, e);
  };
  const parseCond = (cond) => {
    for (const m of cond.matchAll(/(min|max)-width\s*:\s*([\d.]+)(px|em|rem)/g)) add(toPx(m[2], m[3]) + (m[1] === 'max' ? 1 : 0), m[1]);
    for (const m of cond.matchAll(/width\s*(>=|>|<=|<)\s*([\d.]+)(px|em|rem)/g)) {
      const px = toPx(m[2], m[3]);
      add(m[1] === '>' || m[1] === '<=' ? px + 1 : px, m[1].startsWith('>') ? 'min' : 'max');
    }
    for (const m of cond.matchAll(/([\d.]+)(px|em|rem)\s*(<=|<)\s*width/g)) add(toPx(m[1], m[2]) + (m[3] === '<' ? 1 : 0), 'min');
  };
  const walk = (rules, depth = 0) => {
    if (!rules || depth > 8) return;
    for (const r of rules) {
      try {
        if (r instanceof CSSMediaRule) {
          const cond = r.conditionText || r.media.mediaText;
          if (/width/.test(cond)) {
            parseCond(cond);
            const e = conditions.get(cond) || { condition: cond, rules: 0, texts: [] };
            e.rules += r.cssRules.length;
            if (e.texts.length < 400) e.texts.push(...[...r.cssRules].map((x) => x.cssText));
            conditions.set(cond, e);
          }
          walk(r.cssRules, depth + 1);
        } else if (window.CSSContainerRule && r instanceof CSSContainerRule) {
          const cond = `${r.containerName || ''} ${r.containerQuery || r.conditionText}`.trim();
          const e = containers.get(cond) || { condition: cond, rules: 0, texts: [] };
          e.rules += r.cssRules.length;
          if (e.texts.length < 200) e.texts.push(...[...r.cssRules].map((x) => x.cssText));
          containers.set(cond, e);
          walk(r.cssRules, depth + 1);
        } else if (r.cssRules) walk(r.cssRules, depth + 1);
      } catch {}
    }
  };
  for (const text of cssTexts) {
    if (!text) continue;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text.replace(/@import[^;]+;/g, ''));
      walk(sheet.cssRules);
    } catch {}
  }
  return {
    values: [...values.values()].map((v) => ({ ...v, kinds: [...v.kinds] })).sort((a, b) => a.px - b.px),
    conditions: [...conditions.values()].sort((a, b) => b.rules - a.rules),
    containers: [...containers.values()],
  };
}

// One width per real layout range: defaults + the site's most used breakpoints, de-duplicated.
export function suggestWidths(bp, max = 7) {
  const picked = [...DEFAULT_WIDTHS];
  const extra = [...bp.values].filter((v) => v.count >= 2 || bp.values.length <= 6).sort((a, b) => b.count - a.count);
  for (const v of extra) {
    if (picked.length >= max) break;
    if (picked.every((p) => Math.abs(p - v.px) > 40)) picked.push(v.px);
  }
  return picked.sort((a, b) => a - b);
}

// ------------------------------------------------------------------ capture through chrome.debugger
export async function captureResponsive(tabId, widths, { screenshots = true, conditions = [], runInPage }, progress = () => {}) {
  const target = { tabId };
  const send = (method, params = {}) => chrome.debugger.sendCommand(target, method, params);
  await chrome.debugger.attach(target, '1.3');
  const results = [];
  let baseHash = null;
  try {
    await send('Page.enable');
    for (const [i, width] of widths.entries()) {
      const mobile = width < 768;
      const height = mobile ? 812 : width < 1100 ? 1024 : width >= 1800 ? 1080 : 900;
      progress(`Responsive ${i + 1}/${widths.length}: ${width}px…`);
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile, screenWidth: width, screenHeight: height });
      await send('Emulation.setTouchEmulationEnabled', mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      await sleep(900);
      const snap = await runInPage('snapshot', { scroll: true, conditions });
      const r = { width, height, mobile, snap };
      if (baseHash === null) baseHash = snap.htmlHash;
      else if (snap.htmlHash !== baseHash) r.html = await runInPage('outerHtml');
      if (screenshots) {
        try {
          const maxH = Math.min(snap.scrollHeight, 16000);
          const { data } = await send('Page.captureScreenshot', {
            format: 'jpeg',
            quality: 72,
            captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height: maxH, scale: 1 },
          });
          r.screenshot = data; // base64 jpeg
          r.screenshotHeight = maxH;
        } catch (e) {
          r.screenshotError = String(e.message || e);
        }
      }
      results.push(r);
    }
  } finally {
    try {
      await send('Emulation.clearDeviceMetricsOverride');
      await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    } catch {}
    try {
      await chrome.debugger.detach(target);
    } catch {}
  }
  return results;
}

// ------------------------------------------------------------------ analysis
const HEADINGS = /^(h[1-6])\b/;

export function analyzeResponsive(results, bp) {
  const widths = results.map((r) => r.width);
  const byWidth = results.map((r) => new Map(r.snap.items.map((it) => [it.s, it])));

  // element-level changes
  const changes = [];
  const all = new Set(results.flatMap((r) => r.snap.items.map((i) => i.s)));
  for (const s of all) {
    const per = byWidth.map((m) => m.get(s));
    if (per.some((x) => !x)) continue;
    const diff = [];
    const vals = (k) => per.map((x) => (x.v ? x[k] ?? '' : '—'));
    const distinct = (arr) => new Set(arr).size > 1;
    const vis = per.map((x) => x.v);
    const maxArea = Math.max(...per.map((x) => (x.w || 0) * (x.h || 0)));
    if (distinct(vis) && maxArea >= 300) diff.push({ prop: 'visible', values: vis.map((v) => (v ? 'sí' : 'no')), score: 3 });
    const shown = per.filter((x) => x.v);
    if (shown.length >= 2) {
      if (distinct(shown.map((x) => x.d))) diff.push({ prop: 'display', values: vals('d'), score: 2 });
      if (distinct(shown.map((x) => x.fd || ''))) diff.push({ prop: 'flex-direction', values: vals('fd'), score: 3 });
      if (distinct(shown.map((x) => x.gc || 0))) diff.push({ prop: 'columnas grid', values: vals('gc'), score: 3 });
      if (distinct(shown.map((x) => x.fs || ''))) diff.push({ prop: 'font-size', values: vals('fs'), score: HEADINGS.test(s.split(' > ').pop()) ? 2 : 1 });
      if (distinct(shown.map((x) => x.p || ''))) diff.push({ prop: 'position', values: vals('p'), score: 2 });
    }
    if (diff.length) {
      const ref = per[per.length - 1];
      changes.push({ selector: s, diff, score: Math.max(...diff.map((d) => d.score)) + diff.length * 0.1, y: ref.y ?? per.find((x) => x.v)?.y ?? 0 });
    }
  }
  changes.sort((a, b) => b.score - a.score || a.y - b.y);

  // typography per width + fluid clamp()
  const tags = [...new Set(results.flatMap((r) => Object.keys(r.snap.typography)))];
  const typography = tags.map((tag) => ({ tag, values: results.map((r) => r.snap.typography[tag] || null) }));
  const minW = widths[0];
  const maxW = widths[widths.length - 1];
  const fluid = [];
  for (const t of typography) {
    const a = parseFloat(t.values[0]?.fontSize);
    const b = parseFloat(t.values[t.values.length - 1]?.fontSize);
    if (!a || !b || a === b || maxW === minW) continue;
    const slope = (b - a) / (maxW - minW);
    const intercept = a - slope * minW;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    fluid.push({ tag: t.tag, from: a, to: b, css: `${t.tag} { font-size: clamp(${+(lo / 16).toFixed(4)}rem, ${+(intercept / 16).toFixed(4)}rem + ${+(slope * 100).toFixed(4)}vw, ${+(hi / 16).toFixed(4)}rem); } /* ${a}px @${minW} → ${b}px @${maxW} */` });
  }

  // animations that only exist at some widths
  // transitions depend on timing, not on width: only compare animations
  const animSets = results.map((r) => new Set(r.snap.animations.filter((a) => !a.startsWith('CSSTransition'))));
  const allAnims = new Set(animSets.flatMap((s) => [...s]));
  const animOnly = [...allAnims]
    .map((a) => ({ name: a, widths: widths.filter((_, i) => animSets[i].has(a)) }))
    .filter((a) => a.widths.length < widths.length);

  // which media queries are active at each width
  const media = bp.conditions.map((c, ci) => ({ ...c, active: results.map((r) => r.snap.media[ci]) }));

  const summary = results.map((r) => ({
    width: r.width,
    height: r.height,
    mobile: r.mobile,
    scrollHeight: r.snap.scrollHeight,
    visible: r.snap.items.filter((i) => i.v).length,
    hidden: r.snap.items.filter((i) => !i.v).length,
    animations: r.snap.animations.length,
    activeMedia: r.snap.media.filter(Boolean).length,
    domChanged: !!r.html,
  }));

  return { widths, summary, changes: changes.slice(0, 500), typography, fluid, animOnly, media, breakpoints: bp.values, containers: bp.containers };
}

export function responsiveFiles(results, report, meta) {
  const files = [];
  const add = (path, data) => files.push({ path: `responsive/${path}`, data });
  const tbl = (head, rows) => `| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}`;
  for (const r of results) {
    const dir = `${r.width}px`;
    if (r.screenshot) add(`${dir}/screenshot.jpg`, Uint8Array.from(atob(r.screenshot), (c) => c.charCodeAt(0)));
    add(`${dir}/layout.json`, JSON.stringify({ viewport: r.snap.viewport, scrollHeight: r.snap.scrollHeight, typography: r.snap.typography, animations: r.snap.animations, items: r.snap.items }, null, 1));
    if (r.html) add(`${dir}/rendered.html`, r.html);
  }
  add('breakpoints.json', JSON.stringify({ widths: report.widths, breakpoints: report.breakpoints }, null, 2));
  add(
    'media-queries.css',
    report.media.map((m) => `/* ${m.rules} reglas · activa en: ${report.widths.filter((_, i) => m.active[i]).join(', ') || '—'} */\n@media ${m.condition} {\n  ${prettyCss(m.texts.join('\n')).replace(/\n/g, '\n  ')}\n}`).join('\n\n') +
      (report.containers.length ? `\n\n/* ---------- Container queries ---------- */\n${report.containers.map((c) => `@container ${c.condition} {\n  ${prettyCss(c.texts.join('\n')).replace(/\n/g, '\n  ')}\n}`).join('\n\n')}` : '')
  );
  if (report.fluid.length) add('fluid-type.css', `/* Tipografía fluida derivada de ${report.widths[0]}px → ${report.widths[report.widths.length - 1]}px */\n${report.fluid.map((f) => f.css).join('\n')}\n`);
  add('changes.json', JSON.stringify(report.changes, null, 2));
  add(
    'README.md',
    `# Responsive — ${meta.title || meta.host}

${meta.url}

## Anchos capturados
${tbl(['ancho', 'viewport', 'alto de página', 'visibles', 'ocultos', 'animaciones', 'media queries activas', 'DOM distinto'], report.summary.map((s) => [`${s.width}px`, `${s.width}×${s.height}${s.mobile ? ' (móvil)' : ''}`, `${s.scrollHeight}px`, s.visible, s.hidden, s.animations, s.activeMedia, s.domChanged ? 'sí' : 'no']))}

## Breakpoints del CSS
${report.breakpoints.map((b) => `- ${b.px}px (${b.kinds.join('/')}, ${b.count}×)`).join('\n') || '—'}

## Tipografía por ancho
${tbl(['etiqueta', ...report.widths.map((w) => `${w}px`)], report.typography.map((t) => [t.tag, ...t.values.map((v) => (v ? `${v.fontSize} / ${v.lineHeight}` : '—'))]))}

${report.fluid.length ? `Versión fluida con \`clamp()\`: \`fluid-type.css\`\n` : ''}
## Animaciones que dependen del ancho
${report.animOnly.map((a) => `- \`${a.name}\` → solo en ${a.widths.join(', ')}px`).join('\n') || '—'}

## Cambios principales entre tamaños
${tbl(['elemento', 'propiedad', ...report.widths.map((w) => `${w}px`)], report.changes.slice(0, 150).flatMap((c) => c.diff.map((d) => [`\`${c.selector}\``, d.prop, ...d.values.map(String)])))}

## Archivos
- \`<ancho>px/screenshot.jpg\` — página completa a ese ancho
- \`<ancho>px/layout.json\` — posición, tamaño, display y tipografía de cada elemento
- \`<ancho>px/rendered.html\` — solo si el DOM cambia con el ancho (renderizado distinto por JS)
- \`media-queries.css\` — todas las reglas agrupadas por media query
- \`fluid-type.css\` — escala tipográfica fluida
`
  );
  return files;
}
