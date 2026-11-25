import { ZipWriter } from '../lib/zip.js';
import { captureCode, fetchBinary } from '../lib/capture.js';
import { buildAnimationPack } from '../lib/animcode.js';
import { buildDesignSystem, contrast, exportCssVars, exportTailwind, exportShadcn, exportDtcg, exportScss, exportDesignMd, oklchStr } from '../lib/design.js';
import { analyzeResponsive, captureResponsive, detectBreakpoints, responsiveFiles, suggestWidths } from '../lib/responsive.js';
import { absolutizeCss, bytes, escapeHtml as esc, fetchWithTimeout, hashStr, pool, prettyCss, prettyJs, sleep, slug, urlToPath } from '../lib/util.js';
import { clearAll, deleteCompare, deleteEntry, getCompare, getMeta, getSession, listCompares, listEntries, saveCompare, saveEntry, usage } from '../lib/store.js';
import { compareZip, diffMarkdown, pct, planJobs, runCompare, tone } from '../lib/compare.js';
import { discoverPages } from '../lib/sitemap.js';

// ------------------------------------------------------------------ state
const $ = (s) => document.querySelector(s);
const view = $('#view');
const cache = new Map(); // tabId -> session
let tabId = null;
let S = newSession();
let currentTab = 'summary';
let sub = { anim: 'all', code: 'all', assets: 'images' };
let recTimer = null;
let inspecting = false;

function newSession(url = '') {
  return { url, data: null, code: null, anim: null, ds: null, recording: null, picks: [], stale: false, errors: [], bp: null, responsive: null, respWidths: null };
}

const opts = {
  get debuggerMode() { return $('#optDebugger').checked; },
  get sourceMaps() { return $('#optSourceMaps').checked; },
  get assets() { return $('#optAssets').checked; },
};

// registry for delegated actions
let reg = new Map();
let regN = 0;
const R = (v) => {
  const id = 'r' + regN++;
  reg.set(id, v);
  return id;
};

// ------------------------------------------------------------------ helpers
const isRestricted = (url) => !url || /^(chrome|edge|about|chrome-extension|devtools|view-source|chrome-search):/i.test(url) || /chromewebstore\.google\.com|chrome\.google\.com\/webstore/.test(url);

function setStatus(msg, kind = '') {
  const el = $('#status');
  el.textContent = msg || '';
  el.className = `status ${kind}`;
  $('#progress').hidden = kind !== 'busy';
}

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  t.style.animation = 'none';
  void t.offsetWidth;
  t.style.animation = '';
  clearTimeout(toastT);
  toastT = setTimeout(() => (t.hidden = true), 1800);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast('Copiado');
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'pagina';
  }
}

async function download(name, content, type = 'text/plain', dir = slug(hostOf(S.url))) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename: `XXCRA99R/${dir}/${name}`, conflictAction: 'uniquify' });
  } catch {
    const a = document.createElement('a');
    a.href = url;
    a.download = name.split('/').pop();
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const KW_JS = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\b(const|let|var|function|return|if|else|for|while|new|class|import|export|from|await|async|this|true|false|null|undefined|of|in|document|window)\b|(\b\d+(?:\.\d+)?(?:ms|s|px|%|deg|vh|vw|rem|em)?\b)/g;
const KW_CSS = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(@[\w-]+|!important)|(-?\b\d+(?:\.\d+)?(?:ms|s|px|%|deg|vh|vw|rem|em|fr)?\b)|([\w-]+)(?=\s*:[^:{;]*[;}\n])/g;
function highlight(code, lang) {
  code = String(code ?? '');
  if (code.length > 60000 || !/^(js|css|glsl)$/.test(lang)) return esc(code);
  const re = lang === 'css' ? KW_CSS : KW_JS;
  re.lastIndex = 0;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index));
    const [full, c, s, k, n, p] = m;
    const cls = c ? 'c' : s ? 's' : k ? 'k' : n ? 'n' : p ? 'p' : '';
    out += cls ? `<span class="tok-${cls}">${esc(full)}</span>` : esc(full);
    last = m.index + full.length;
    if (full.length === 0) re.lastIndex++;
  }
  return out + esc(code.slice(last));
}

// ------------------------------------------------------------------ page bridge
async function injectIn(tid, file, world = 'MAIN') {
  await chrome.scripting.executeScript({ target: { tabId: tid }, files: [file], world });
}
async function pageIn(tid, fn, ...args) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tid },
    world: 'MAIN',
    func: (name, a) => window.__scraper[name](...a),
    args: [fn, args],
  });
  return res?.result;
}
const inject = (file, world = 'MAIN') => injectIn(tabId, file, world);
const page = (fn, ...args) => pageIn(tabId, fn, ...args);

// ------------------------------------------------------------------ CSS analysis in the panel (for cross-origin sheets the page could not read)
function analyzeCssText(text, source, data) {
  let sheet;
  try {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(text.replace(/@import[^;]+;/g, ''));
  } catch {
    return;
  }
  const A = data.animations;
  const seen = new Set(A.keyframes.map((k) => k.cssText));
  const STATE = /:(hover|focus|focus-visible|focus-within|active|checked|target|open)\b/;
  const ANIM = /(^|-)(animation|transition|animation-timeline|view-timeline|scroll-timeline|animation-range|offset-path|view-transition-name)/;
  const ctxOf = (r) => (r instanceof CSSMediaRule ? `@media ${r.conditionText}` : r instanceof CSSSupportsRule ? `@supports ${r.conditionText}` : r.cssText.split('{')[0].trim());
  const wrap = (css, ctx) => ctx.reduceRight((acc, c) => `${c} {\n  ${acc}\n}`, css);
  const walk = (rules, ctx) => {
    for (const r of rules) {
      try {
        if (r instanceof CSSKeyframesRule) {
          const css = wrap(r.cssText, ctx);
          if (!seen.has(css)) {
            seen.add(css);
            A.keyframes.push({ name: r.name, cssText: css, source, steps: r.cssRules.length });
          }
        } else if (r instanceof CSSFontFaceRule) {
          const family = r.style.getPropertyValue('font-family').replace(/["']/g, '').trim();
          const srcs = [...r.style.getPropertyValue('src').matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map((m) => m[2]);
          if (!data.design.fontFaces.some((f) => f.cssText === r.cssText)) data.design.fontFaces.push({ family, weight: r.style.getPropertyValue('font-weight'), style: r.style.getPropertyValue('font-style'), srcs, cssText: r.cssText, source });
        } else if (window.CSSPropertyRule && r instanceof CSSPropertyRule) {
          A.properties.push({ name: r.name, cssText: r.cssText, source });
        } else if (r instanceof CSSStyleRule) {
          const props = [];
          for (let i = 0; i < r.style.length; i++) if (ANIM.test(r.style[i])) props.push(r.style[i]);
          const css = wrap(r.cssText, ctx);
          if (props.length) {
            const entry = { selector: r.selectorText, cssText: css, props: [...new Set(props.map((p) => p.replace(/-(name|duration|timing-function|delay|iteration-count|direction|fill-mode|play-state|property|behavior)$/, '')))], source };
            A.animatedRules.push(entry);
            if (props.some((p) => /timeline|animation-range/.test(p))) A.scrollDriven.push(entry);
          }
          if (STATE.test(r.selectorText) && r.style.length) A.stateRules.push({ selector: r.selectorText, cssText: css, source });
          if (/::view-transition/.test(r.selectorText)) A.viewTransitions.push({ cssText: css, source });
          if (r.cssRules?.length) walk(r.cssRules, [...ctx, r.selectorText]);
        } else if (r.cssRules) {
          walk(r.cssRules, [...ctx, ctxOf(r)]);
        }
      } catch {}
    }
  };
  walk(sheet.cssRules, []);
}

// ------------------------------------------------------------------ capture
// parse CSS the page couldn't read (cross-origin) to recover keyframes / transitions / fonts
function analyzeCodeCss(data, code) {
  const readable = new Set(data.stylesheets.filter((s) => s.readable && s.href).map((s) => s.href));
  for (const f of code.files) {
    if (f.kind !== 'css' || !f.text) continue;
    if (f.url && f.url !== data.meta.url && readable.has(f.url)) continue;
    if (f.from === 'inline' || f.from === 'cssom') continue;
    analyzeCssText(f.text, f.url || f.label || f.path, data);
  }
  for (const s of code.sources) if (/\.(s?css|less|styl)$/.test(s.path)) analyzeCssText(s.text, `sources/${s.path}`, data);
}

// The whole capture for one tab: page analysis, code download, CSS analysis, animations, design system.
async function runPipeline(tid, { recording = null, progress = () => {}, debuggerMode = opts.debuggerMode, sourceMaps = opts.sourceMaps } = {}) {
  progress('Analizando la página…');
  await injectIn(tid, 'content/collector.js');
  const data = await pageIn(tid, 'collect', {});
  if (!data) throw new Error('La página no devolvió datos');
  data.linkInfo = (await pageIn(tid, 'links').catch(() => [])) || [];
  progress(`DOM analizado: ${data.meta.elementCount} elementos en ${data.timing} ms`);
  const code = await captureCode(tid, data, { debuggerMode, sourceMaps }, progress);
  analyzeCodeCss(data, code);
  return { data, code, errors: code.errors, recording, anim: buildAnimationPack(data, code, recording), ds: buildDesignSystem(data) };
}

async function capture() {
  leaveHistoryView();
  if (isRestricted(S.url)) return setStatus('Chrome no permite capturar esta página.', 'err');
  const btn = $('#btnCapture');
  btn.disabled = true;
  try {
    const res = await runPipeline(tabId, { recording: S.recording, progress: (m) => setStatus(m, 'busy') });
    Object.assign(S, res, { stale: false });
    const { code } = S;
    persist();
    const kb = code.files.reduce((s, f) => s + (f.size || 0), 0) + code.sources.reduce((s, f) => s + f.size, 0);
    setStatus(`Listo · ${code.files.length} archivos${code.sources.length ? ` + ${code.sources.length} fuentes originales` : ''} · ${bytes(kb)} de código · ${S.anim.count} piezas de animación`);
    loadFonts();
  } catch (e) {
    console.error(e);
    setStatus(`Error: ${e.message || e}`, 'err');
  } finally {
    btn.disabled = false;
    renderAll();
  }
}

// load the site's fonts into the panel so the Design tab can preview them
const loadedFonts = new Set();
async function loadFonts() {
  const faces = (S.data?.design.fontFaces || []).filter((f) => f.srcs?.length).slice(0, 12);
  await pool(faces, 4, async (f) => {
    const key = f.family + f.weight + f.style;
    if (loadedFonts.has(key)) return;
    loadedFonts.add(key);
    try {
      const src = f.srcs.find((s) => /woff2/.test(s)) || f.srcs[0];
      const { buf } = await fetchBinary(src, 8_000_000);
      const face = new FontFace(f.family, buf, { weight: f.weight || 'normal', style: f.style || 'normal' });
      await face.load();
      document.fonts.add(face);
    } catch {}
  });
}

// ------------------------------------------------------------------ recorder
async function toggleRecord() {
  leaveHistoryView();
  if (isRestricted(S.url)) return setStatus('Chrome no permite grabar esta página.', 'err');
  const btn = $('#btnRecord');
  try {
    await inject('content/collector.js');
    const st = await page('recStatus');
    if (!st?.running) {
      await page('recStart');
      btn.classList.add('rec');
      btn.textContent = 'Detener';
      setStatus('Grabando… haz scroll, pasa el ratón y haz clic en la página.', 'busy');
      recTimer = setInterval(async () => {
        try {
          const s = await page('recStatus');
          if (s?.running) setStatus(`● ${(s.elapsed / 1000).toFixed(1)}s · ${s.animations} animaciones · ${s.tracks} elementos movidos por JS · ${s.events} eventos`, 'busy');
        } catch {}
      }, 400);
    } else {
      clearInterval(recTimer);
      const rec = await page('recStop');
      btn.classList.remove('rec');
      btn.textContent = 'Grabar';
      S.recording = rec;
      setStatus(`Grabación: ${rec.animations.length} animaciones, ${rec.tracks.length} elementos movidos por JS, ${rec.classChanges.length} cambios de clase.`);
      if (S.data) {
        S.anim = buildAnimationPack(S.data, S.code, S.recording);
        persist();
      }
      else await capture();
      currentTab = 'anim';
      sub.anim = 'recording';
      renderAll();
    }
  } catch (e) {
    clearInterval(recTimer);
    btn.classList.remove('rec');
    btn.textContent = 'Grabar';
    setStatus(`Error al grabar: ${e.message || e}`, 'err');
  }
}

// ------------------------------------------------------------------ inspector
async function toggleInspector(force) {
  leaveHistoryView();
  if (isRestricted(S.url)) return setStatus('Chrome no permite inspeccionar esta página.', 'err');
  try {
    await inject('content/inspector.js', 'ISOLATED');
    const next = force ?? !inspecting;
    if (next) {
      // give the inspector the text of cross-origin stylesheets so it can match their rules
      const [{ result: hrefs } = {}] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => [...document.styleSheets].filter((s) => { try { s.cssRules; return false; } catch { return !!s.href; } }).map((s) => s.href),
      });
      const sheets = [];
      for (const href of hrefs || []) {
        let text = S.code?.files.find((f) => f.url === href)?.text;
        if (!text) {
          try {
            text = absolutizeCss((await fetchWithTimeout(href)).body, href);
          } catch {}
        }
        if (text) sheets.push({ href, text });
      }
      await chrome.tabs.sendMessage(tabId, { type: 'scraper:css-texts', sheets });
    }
    const res = await chrome.tabs.sendMessage(tabId, { type: 'scraper:inspector-set', active: next });
    setInspecting(res?.active);
    if (res?.active) setStatus('Inspector activo: pasa el ratón y haz clic en un elemento. Esc para salir.', 'busy');
    else setStatus('');
  } catch (e) {
    setStatus(`No se pudo activar el inspector: ${e.message || e}`, 'err');
  }
}
function setInspecting(on) {
  inspecting = !!on;
  $('#btnInspect').classList.toggle('on', inspecting);
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (sender.tab?.id !== tabId) return;
  if (msg.type === 'scraper:picked') {
    S.picks.unshift({ ...msg.data, at: Date.now() });
    persist();
    currentTab = 'inspect';
    toast(`Capturado ${msg.data.label}`);
    renderAll();
  } else if (msg.type === 'scraper:picked-error') {
    setStatus(`Error al capturar el elemento: ${msg.error}`, 'err');
  } else if (msg.type === 'scraper:inspector-state') {
    setInspecting(msg.active);
    if (!msg.active) setStatus('');
  }
});

// ------------------------------------------------------------------ deep mode
async function refreshDeep() {
  const origins = (await chrome.runtime.sendMessage({ type: 'scraper:deep-get' })) || [];
  let origin = '';
  try {
    origin = new URL(S.url).origin;
  } catch {}
  $('#optDeep').checked = origins.includes(origin);
  $('#optDeep').disabled = isRestricted(S.url);
}
async function setDeep(enabled) {
  const origin = new URL(S.url).origin;
  const res = await chrome.runtime.sendMessage({ type: 'scraper:deep-set', origin, enabled });
  if (res?.error) return setStatus(`Modo profundo: ${res.error}`, 'err');
  toast(enabled ? 'Modo profundo activo · recargando' : 'Modo profundo desactivado · recargando');
  S = newSession(S.url);
  cache.set(tabId, S);
  await chrome.tabs.reload(tabId);
  renderAll();
}

// ------------------------------------------------------------------ exports
function buildClone({ keepScripts = false, reveal = true } = {}) {
  const { data, code } = S;
  const doc = new DOMParser().parseFromString(data.html.rendered, 'text/html');
  const byUrl = new Map(code.files.filter((f) => f.kind === 'css' && f.url).map((f) => [f.url, f.text]));
  doc.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]').forEach((m) => m.remove());
  doc.querySelectorAll('link[rel~="stylesheet"]').forEach((l) => {
    const href = new URL(l.getAttribute('href'), data.meta.url).href;
    const text = byUrl.get(href);
    if (!text) {
      l.setAttribute('href', href);
      return;
    }
    const st = doc.createElement('style');
    st.setAttribute('data-href', href);
    if (l.media && l.media !== 'all') st.media = l.media;
    st.textContent = text;
    l.replaceWith(st);
  });
  // constructed / adopted sheets
  const adopted = data.stylesheets.filter((s) => /adopted/.test(s.kind) && s.text).map((s) => s.text);
  if (adopted.length) {
    const st = doc.createElement('style');
    st.setAttribute('data-from', 'adoptedStyleSheets');
    st.textContent = adopted.join('\n');
    doc.head.appendChild(st);
  }
  if (!keepScripts) {
    doc.querySelectorAll('script').forEach((s) => {
      if (s.type && !/javascript|module|^$/.test(s.type)) return;
      s.remove();
    });
    doc.querySelectorAll('link[rel="modulepreload"],link[rel="preload"][as="script"]').forEach((l) => l.remove());
  } else {
    doc.querySelectorAll('script[src]').forEach((s) => s.setAttribute('src', new URL(s.getAttribute('src'), data.meta.url).href));
  }
  if (reveal) {
    // content hidden by JS reveal animations (opacity:0 / translate set inline) becomes visible
    doc.querySelectorAll('[style]').forEach((el) => {
      const st = el.getAttribute('style');
      if (/opacity:\s*0(\.0+)?\s*(;|$)|visibility:\s*hidden/.test(st)) {
        el.setAttribute('style', st.replace(/opacity:\s*[^;]+;?/g, '').replace(/visibility:\s*hidden;?/g, '').replace(/transform:\s*[^;]+;?/g, '').replace(/translate:\s*[^;]+;?/g, ''));
      }
    });
    doc.querySelectorAll('[data-aos]').forEach((el) => el.classList.add('aos-animate'));
  }
  let base = doc.querySelector('base');
  if (!base) {
    base = doc.createElement('base');
    doc.head.prepend(base);
  }
  base.setAttribute('href', data.meta.url);
  const note = doc.createComment(` Clonado de ${data.meta.url} con XXCRA99R · ${data.meta.capturedAt} `);
  doc.documentElement.prepend(note);
  return `${data.meta.doctype || '<!DOCTYPE html>'}\n${doc.documentElement.outerHTML}`;
}

function tokensFiles() {
  const ds = S.ds;
  return [
    ['tokens/tokens.css', exportCssVars(ds), 'CSS variables'],
    ['tokens/tailwind.css', exportTailwind(ds), 'Tailwind v4 @theme'],
    ['tokens/shadcn.css', exportShadcn(ds), 'shadcn/ui'],
    ['tokens/tokens.json', exportDtcg(ds), 'DTCG JSON'],
    ['tokens/_tokens.scss', exportScss(ds), 'SCSS'],
    ['DESIGN.md', exportDesignMd(S.data, ds, S.anim), 'DESIGN.md'],
  ];
}

function assetList() {
  const { data, code } = S;
  const out = [];
  const seen = new Set();
  const add = (url, dir, name) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, dir, name });
  };
  data.assets.images.forEach((i) => add(i.url, 'images'));
  data.assets.videos.forEach((v) => {
    v.srcs.forEach((s) => add(s, 'video'));
    if (v.poster) add(v.poster, 'images');
  });
  data.assets.audio.forEach((a) => add(a.src, 'audio'));
  data.design.fontFaces.forEach((f) => {
    const best = f.srcs.find((s) => /woff2/i.test(s)) || f.srcs[0];
    if (best) add(best, 'fonts');
  });
  data.resources.filter((r) => /\.(glb|gltf|riv|splinecode|usdz|hdr|ktx2|lottie)(\?|$)/i.test(r.url)).forEach((r) => add(r.url, '3d'));
  (data.animations.libraryData.spline || []).forEach((u) => add(u, '3d'));
  void code;
  return out;
}

async function buildZip({ withAssets = opts.assets, only = null } = {}) {
  const { data, code, anim } = S;
  const zip = new ZipWriter();
  const root = `${slug(data.meta.host)}-xxcra99r`;
  const put = (p, c) => zip.add(`${root}/${p}`, c);
  const want = (k) => !only || only === k;

  if (want('code')) {
    for (const f of code.files) put(f.path, f.text);
    for (const s of code.sources) put(`sources/${s.path}`, s.text);
  }
  if (want('anim') || !only) for (const f of anim.files) put(f.path, f.text);
  if (!only) {
    for (const [p, text] of tokensFiles()) put(p, text);
    S.picks.forEach((p, i) => put(`components/${String(S.picks.length - i).padStart(2, '0')}-${slug(p.label)}.html`, p.component));
    put('clone/index.html', buildClone());
    const report = { ...data, html: undefined, code: { files: code.files.map(({ text, ...f }) => f), sources: code.sources.map(({ text, ...s }) => s), errors: code.errors } };
    put('report.json', JSON.stringify(report, null, 2));
    put('README.md', readme());
  }
  if (S.responsive && (!only || only === 'responsive')) for (const f of S.responsive.files) put(f.path, f.data);
  if (withAssets && (!only || only === 'assets')) {
    const list = assetList();
    let total = 0;
    let done = 0;
    await pool(list, 6, async (a) => {
      if (total > 400_000_000) return;
      try {
        const { buf, contentType } = await fetchBinary(a.url, a.dir === 'video' ? 80_000_000 : 30_000_000);
        total += buf.byteLength;
        const p = urlToPath(a.url, { contentType, fallbackExt: '' });
        put(`assets/${a.dir}/${p}`, new Uint8Array(buf));
      } catch {}
      done++;
      if (done % 5 === 0) setStatus(`Descargando assets ${done}/${list.length}…`, 'busy');
    });
    data.assets.svgs.forEach((s, i) => put(`assets/svg/${String(i + 1).padStart(3, '0')}-${slug(s.symbol || s.el || 'svg').slice(0, 40)}.svg`, s.markup.includes('xmlns') ? s.markup : s.markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')));
  }
  return zip.toBlob();
}

function readme() {
  const { data, code, anim } = S;
  return `# ${data.meta.title || data.meta.host}

Capturado con **XXCRA99R** — ${data.meta.capturedAt}
URL: ${data.meta.url}

| | |
|---|---|
| Archivos de código | ${code.files.length} (${code.files.filter((f) => f.kind === 'css').length} CSS · ${code.files.filter((f) => f.kind === 'js').length} JS) |
| Fuentes originales (source maps) | ${code.sources.length} |
| Piezas de animación | ${anim.count} |
| @keyframes | ${data.animations.keyframes.length} |
| Librerías | ${data.libraries.map((l) => l.name).join(', ') || '—'} |
| Modo profundo | ${data.meta.deepMode ? 'sí' : 'no'} |

## Estructura
- \`html/\` — HTML renderizado (DOM tras ejecutar JS) y HTML original del servidor
- \`css/\`, \`js/\`, \`data/\` — todo el código descargado, con la ruta de su URL
- \`sources/\` — archivos fuente originales reconstruidos desde source maps
- \`animations/\` — todo el movimiento: @keyframes, transiciones, GSAP, Lottie, shaders, grabaciones (ver su README)
- \`tokens/\` — design system: CSS variables, Tailwind v4, shadcn/ui, DTCG, SCSS
- \`DESIGN.md\` — especificación de diseño para agentes de código
- \`components/\` — elementos capturados con el inspector, como HTML autónomo
- \`clone/index.html\` — clon de la página en un solo archivo (CSS incrustado)
- \`assets/\` — imágenes, SVG, fuentes, vídeos y modelos 3D
${S.responsive ? `- \`responsive/\` — capturas y layout a ${S.responsive.report.widths.join(', ')}px, media queries, tipografía fluida\n` : ''}
- \`report.json\` — todos los datos en bruto

${code.errors.length ? `## No se pudieron descargar\n${code.errors.slice(0, 80).map((e) => `- ${e.url} — ${e.error}`).join('\n')}` : ''}
`;
}

// ------------------------------------------------------------------ rendering
function renderAll() {
  reg = new Map();
  regN = 0;
  $('#host').textContent = S.url ? hostOf(S.url) : '—';
  $('#btnZip').disabled = !S.data;
  const d = S.data;
  $('#cAnim').textContent = S.anim ? S.anim.count : '';
  $('#cCode').textContent = S.code ? S.code.files.length + S.code.sources.length : '';
  $('#cAssets').textContent = d ? d.assets.images.length + d.assets.svgs.length + d.assets.videos.length : '';
  $('#cPicks').textContent = S.picks.length || '';
  $('#cResp').textContent = S.responsive ? S.responsive.report.widths.length : '';
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === currentTab)));
  const r = { summary: renderSummary, anim: renderAnim, code: renderCode, design: renderDesign, assets: renderAssets, inspect: renderInspect, responsive: renderResponsive, site: renderSite, compare: renderCompare, history: renderHistory }[currentTab];
  const banner = S.fromHistory
    ? `<div class="card hist-banner"><span>Captura guardada · ${esc(new Date(S.fromHistory.capturedAt).toLocaleString('es'))}<br><b>${esc(S.data?.meta.title || S.url)}</b></span><button class="btn sm" data-act="leave-history">Volver a la página actual</button></div>`
    : '';
  // keep the scroll of inner lists (e.g. the site page list) when a click re-renders the same tab
  const scrolls = [...view.querySelectorAll('[data-keep-scroll]')].map((el) => [el.dataset.keepScroll, el.scrollTop]);
  view.innerHTML = banner + r();
  for (const [k, top] of scrolls) {
    const el = view.querySelector(`[data-keep-scroll="${k}"]`);
    if (el) el.scrollTop = top;
  }
  document.querySelector('#tabs [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

const emptyState = (msg = 'Pulsa <b>Capturar</b> para extraer el código, el diseño, los assets y las animaciones de esta página.') => {
  if (isRestricted(S.url)) msg = 'Chrome no permite que las extensiones lean esta página (chrome://, Web Store…). Abre cualquier web normal.';
  return `<div class="empty"><div class="big">X9</div><p>${msg}</p><p style="font-size:12px">Truco: activa <b>Grabar</b> y haz scroll o hover para captar animaciones disparadas por JS.</p></div>`;
};

function itemHtml(it, open = false) {
  const id = R(it);
  return `<div class="item${open ? ' open' : ''}" data-id="${id}">
    <div class="item-head" data-act="toggle">
      <div class="t"><b>${esc(it.title)}</b>${it.subtitle ? `<span>${esc(it.subtitle)}</span>` : ''}</div>
      <div class="item-tools">
        ${it.selector ? `<button class="btn sm" data-act="hl" title="Resaltar en la página">◎</button><button class="btn sm" data-act="replay" title="Reiniciar sus animaciones">↻</button>` : ''}
        ${it.code ? `<button class="btn sm" data-act="copy">Copiar</button>` : ''}
        ${it.download ? `<button class="btn sm" data-act="dlitem" title="Descargar">↓</button>` : ''}
      </div>
    </div>
    ${it.code ? `<div class="item-body"><pre class="code">${open ? highlight(it.code, it.lang) : ''}</pre></div>` : ''}
  </div>`;
}

function listHtml(items, step = 40) {
  if (!items.length) return '';
  const id = R({ items, shown: step });
  return `<div data-list="${id}">${items.slice(0, step).map((i) => itemHtml(i)).join('')}${items.length > step ? `<button class="btn more" data-act="more" data-list-id="${id}">Mostrar más (${items.length - step})</button>` : ''}</div>`;
}

function renderSummary() {
  const d = S.data;
  if (!d) return emptyState();
  const c = S.code;
  const A = d.animations;
  const stale = S.stale ? `<div class="card" style="padding:10px;margin-bottom:12px;border-color:var(--x-warning);color:var(--x-warning)">La página cambió desde la captura. Vuelve a pulsar Capturar.</div>` : '';
  const stats = [
    [c.files.filter((f) => f.kind === 'css').length, 'archivos CSS'],
    [c.files.filter((f) => f.kind === 'js').length, 'archivos JS'],
    [c.sources.length, 'fuentes originales'],
    [A.keyframes.length, '@keyframes'],
    [A.animatedRules.length, 'reglas animadas'],
    [A.running.length, 'animaciones activas'],
    [d.assets.images.length, 'imágenes'],
    [d.assets.svgs.length, 'SVG'],
    [d.design.fontFaces.length, '@font-face'],
  ];
  const cats = { animation: 'Animación', scroll: 'Scroll', text: 'Texto', '3d': '3D / Canvas', transition: 'Transiciones de página', ui: 'UI', framework: 'Framework', css: 'CSS', builder: 'Plataforma', generator: 'Generador' };
  const byCat = {};
  d.libraries.forEach((l) => (byCat[l.category] ||= []).push(l));
  const exportsHtml = `<div class="export-grid">
    <button class="btn" data-act="zip">ZIP completo</button>
    <button class="btn" data-act="clone">Clon (.html)</button>
    <button class="btn" data-act="clone-live">Clon con scripts</button>
    <button class="btn" data-act="designmd">DESIGN.md</button>
    <button class="btn" data-act="zip-anim">ZIP animaciones</button>
    <button class="btn" data-act="report">report.json</button>
  </div>`;
  return `${stale}
  <div class="section"><div class="card" style="padding:10px">
    <div class="meta"><b>${esc(d.meta.title || '(sin título)')}</b></div>
    <div class="meta">${esc(d.meta.url)}</div>
    ${d.meta.metaTags.description ? `<div class="meta" style="margin-top:4px">${esc(d.meta.metaTags.description)}</div>` : ''}
    <div class="meta" style="margin-top:6px">${d.meta.elementCount} elementos · ${d.meta.shadowRootCount} shadow roots · ${d.meta.deepMode ? '<span style="color:var(--x-sky)">modo profundo activo</span>' : 'modo normal'}</div>
  </div></div>
  <div class="section"><h3>Captura</h3><div class="grid-stats">${stats.map(([n, l]) => `<div class="card stat"><b>${n}</b><span>${l}</span></div>`).join('')}</div></div>
  <div class="section"><h3>Tecnologías detectadas</h3>${Object.entries(byCat).map(([k, ls]) => `<div style="margin-bottom:8px"><div class="meta" style="margin-bottom:4px">${cats[k] || k}</div><div class="chips">${ls.map((l) => `<span class="chip ${['animation', 'scroll', '3d', 'text', 'transition'].includes(k) ? 'hot' : ''}">${esc(l.name)}${l.version && l.version !== '?' ? ` <i>${esc(l.version)}</i>` : ''}</span>`).join('')}</div></div>`).join('') || '<div class="meta">Nada reconocible.</div>'}</div>
  <div class="section"><h3>Exportar</h3>${exportsHtml}</div>
  ${S.errors.length ? `<div class="section"><h3>No se pudieron descargar <span class="n">${S.errors.length}</span></h3>${listHtml(S.errors.map((e) => ({ title: e.url, subtitle: e.error })), 15)}</div>` : ''}`;
}

function renderAnim() {
  if (!S.anim) return emptyState();
  const secs = S.anim.sections;
  const SHORT = { recording: 'Grabación', libs: 'Librerías', keyframes: '@keyframes', rules: 'Transiciones', states: ':hover', modern: 'Scroll-driven', running: 'Activas', gsap: 'GSAP', waapi: 'JS grabado', lottie: 'Lottie', config: 'Configs', cssinjs: 'CSS-in-JS', smil: 'SVG', shaders: 'Shaders', snippets: 'Código JS' };
  const tabs = [['all', 'Todo'], ...secs.map((s) => [s.id, SHORT[s.id] || s.title])];
  if (!secs.some((s) => s.id === sub.anim)) sub.anim = 'all';
  const shown = sub.anim === 'all' ? secs : secs.filter((s) => s.id === sub.anim);
  const recCard = !S.recording
    ? `<div class="card" style="padding:10px;margin-bottom:12px;font-size:12px;color:var(--x-mute)">Muchas animaciones solo existen mientras ocurren (GSAP, Framer Motion, scroll reveals). Pulsa <b style="color:var(--x-ink)">Grabar</b>, interactúa con la página y pulsa <b style="color:var(--x-ink)">Detener</b>: se convierten en <code>@keyframes</code> y <code>el.animate()</code>.${!S.data.meta.deepMode ? ' Para shaders y llamadas GSAP exactas activa <b style="color:var(--x-ink)">Modo profundo</b> en Opciones.' : ''}</div>`
    : '';
  return `${recCard}
  <div class="sub-tabs">${tabs.map(([id, t]) => `<button data-act="sub" data-sub="anim" data-val="${id}" class="${sub.anim === id ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>
  <div class="row" style="margin-bottom:10px"><button class="btn sm" data-act="zip-anim">Descargar animaciones (.zip)</button><button class="btn sm" data-act="copy-all-kf">Copiar todos los @keyframes</button></div>
  ${shown.map((s) => `<div class="section"><h3>${esc(s.title)} <span class="n">${s.items.length}</span></h3>${s.id === 'libs' ? `<div class="chips">${s.items.map((i) => `<span class="chip hot">${esc(i.title)} <i>${esc(i.subtitle)}</i></span>`).join('')}</div>` : listHtml(s.items, sub.anim === 'all' ? 8 : 40)}</div>`).join('')}`;
}

function renderCode() {
  if (!S.code) return emptyState();
  const c = S.code;
  const groups = [
    ['all', 'Todo'],
    ['html', 'HTML'],
    ['css', 'CSS'],
    ['js', 'JS'],
    ['src', `Fuentes originales`],
    ['json', 'JSON'],
  ];
  const files = [
    ...c.files.map((f) => ({ ...f, group: f.kind })),
    ...c.sources.map((s) => ({ path: `sources/${s.path}`, text: s.text, size: s.size, group: 'src', kind: s.path.split('.').pop(), from: 'source map', nodeModules: s.nodeModules })),
  ];
  const list = sub.code === 'all' ? files : files.filter((f) => f.group === sub.code);
  const id = R(list);
  return `<input class="search" id="codeSearch" placeholder="Filtrar archivos · Enter para buscar dentro del código" value="${esc(sub.codeQuery || '')}" data-list-id="${id}">
  <div class="sub-tabs">${groups.map(([g, t]) => `<button data-act="sub" data-sub="code" data-val="${g}" class="${sub.code === g ? 'on' : ''}">${t} <span class="count">${g === 'all' ? files.length : files.filter((f) => f.group === g).length}</span></button>`).join('')}</div>
  <div class="row" style="margin-bottom:10px"><button class="btn sm" data-act="zip-code">Descargar código (.zip)</button></div>
  <div id="searchResults"></div>
  <div id="fileList">${fileListHtml(list, sub.codeQuery)}</div>`;
}

function fileListHtml(list, q = '') {
  const ql = (q || '').toLowerCase();
  const filtered = ql ? list.filter((f) => f.path.toLowerCase().includes(ql)) : list;
  const sorted = [...filtered].sort((a, b) => (a.nodeModules ? 1 : 0) - (b.nodeModules ? 1 : 0) || a.path.localeCompare(b.path));
  return sorted
    .slice(0, 600)
    .map((f) => {
      const id = R(f);
      const badge = f.group === 'src' ? 'src' : f.kind;
      return `<div class="file" data-act="open" data-id="${id}" title="${esc(f.url || f.path)}"><span class="badge ${badge}">${esc(f.group === 'src' ? f.kind : f.kind)}</span><span class="name">${esc(f.label ? `${f.label} — ${f.path}` : f.path)}</span><span class="sz">${bytes(f.size)}</span></div>`;
    })
    .join('') + (sorted.length > 600 ? `<div class="meta">… y ${sorted.length - 600} más (todos en el ZIP)</div>` : '');
}

function openViewer(f) {
  const lang = /css|scss|less/.test(f.kind) ? 'css' : /js|ts|jsx|tsx|mjs|vue|svelte/.test(f.kind) ? 'js' : f.kind === 'glsl' ? 'glsl' : 'text';
  const v = document.createElement('div');
  v.className = 'viewer';
  let pretty = false;
  const text = () => {
    const t = pretty ? (lang === 'css' ? prettyCss(f.text) : lang === 'js' ? prettyJs(f.text, 2_000_000) : f.text) : f.text;
    return t.length > 1_500_000 ? t.slice(0, 1_500_000) + '\n\n/* … truncado en la vista; completo en el ZIP / descarga */' : t;
  };
  const paint = () => (v.querySelector('pre').innerHTML = highlight(text(), lang));
  v.innerHTML = `<header><button class="btn sm" data-v="close">←</button><span class="name" title="${esc(f.url || f.path)}">${esc(f.path)}</span>
    ${lang !== 'text' ? '<button class="btn sm" data-v="pretty">Formatear</button>' : ''}<button class="btn sm" data-v="copy">Copiar</button><button class="btn sm" data-v="dl">↓</button></header><pre class="code"></pre>`;
  paint();
  v.addEventListener('click', (e) => {
    const a = e.target.closest('[data-v]')?.dataset.v;
    if (a === 'close') v.remove();
    if (a === 'copy') copy(text());
    if (a === 'dl') download(f.path.split('/').pop() || 'file.txt', f.text);
    if (a === 'pretty') {
      pretty = !pretty;
      e.target.classList.toggle('on', pretty);
      paint();
    }
  });
  document.body.appendChild(v);
}

function searchCode(q) {
  const res = [];
  const all = [...S.code.files, ...S.code.sources.map((s) => ({ ...s, path: `sources/${s.path}`, kind: s.path.split('.').pop() }))];
  const ql = q.toLowerCase();
  for (const f of all) {
    if (!f.text) continue;
    const lower = f.text.toLowerCase();
    let idx = lower.indexOf(ql);
    let n = 0;
    while (idx !== -1 && n < 5) {
      const s = Math.max(0, idx - 80);
      res.push({ title: f.path, subtitle: f.text.slice(s, idx + q.length + 120).replace(/\s+/g, ' '), file: f });
      idx = lower.indexOf(ql, idx + q.length);
      n++;
    }
    if (res.length > 200) break;
  }
  return res;
}

function swatch(hex, sub2 = '') {
  return `<div class="sw" data-act="copytext" data-text="${esc(hex)}" title="Copiar ${esc(hex)} · ${esc(oklchStr(hex.slice(0, 7)))}"><div class="c" style="background:${esc(hex)}"></div><div class="l">${esc(hex)}<i>${esc(sub2)}</i></div></div>`;
}

function renderDesign() {
  if (!S.ds) return emptyState();
  const ds = S.ds;
  const D = S.data.design;
  const roles = Object.entries(ds.roles).filter(([, v]) => v);
  const scales = Object.entries({ ...ds.palettes }).map(([name, sc]) => `<div class="scale-label"><span>${name}</span><span>50 → 950</span></div><div class="scale">${Object.entries(sc).map(([k, v]) => `<div style="background:${v}" title="${name}-${k} ${v}" data-act="copytext" data-text="${v}"></div>`).join('')}</div>`).join('');
  const pairs = D.contrastPairs.filter((p) => { const [a, b] = p.value.split('|'); return a.slice(0, 7) !== b.slice(0, 7) && a.length === 7; }).slice(0, 10).map((p) => {
    const [fg, bg] = p.value.split('|');
    const r = contrast(fg, bg);
    return `<div class="pair" style="background:${bg};color:${fg}"><b>Aa</b> ${fg} / ${bg}<span class="r">${r.toFixed(2)} ${r >= 4.5 ? 'AA ✓' : r >= 3 ? 'AA grande' : '✗'}</span></div>`;
  }).join('');
  const fonts = ds.families.map((f) => `<div class="card font-card"><div class="meta"><b>${esc(f.family)}</b> · ${f.weights.join(', ')} · ${f.usage} usos</div><div class="sample" style="font-family:${esc(f.stack)}">The quick brown fox · 0123456789</div><div class="meta">${esc(f.tags.slice(0, 8).join(', '))}</div></div>`).join('');
  const faces = [...new Map(D.fontFaces.map((f) => [f.family + f.weight + f.style, f])).values()];
  const faceItems = faces.map((f) => ({ title: `${f.family} ${f.weight || ''} ${f.style || ''}`, subtitle: (f.srcs[0] || '').split('/').pop(), code: f.cssText, lang: 'css', download: f.srcs[0] ? { url: f.srcs.find((s) => /woff2/.test(s)) || f.srcs[0] } : null }));
  const typeRows = [...ds.typeScale].reverse().map((t) => `<div class="type-row"><span>${t.name} · ${t.px}</span><b style="font-size:${Math.min(t.px, 44)}px;font-family:${esc(ds.fonts.heading?.stack || 'inherit')}">Aa Movimiento</b></div>`).join('');
  const exportsBtns = tokensFiles().map(([p, , label]) => `<button class="btn" data-act="token" data-path="${p}">${label}</button>`).join('');
  return `
  <div class="section"><h3>Roles</h3><div class="swatches">${roles.map(([k, v]) => swatch(v, k)).join('')}</div></div>
  <div class="section"><h3>Escalas generadas</h3>${scales}</div>
  <div class="section"><h3>Colores de la página <span class="n">${D.colors.length}</span></h3><div class="swatches">${D.colors.slice(0, 48).map((c) => swatch(c.value, `${c.count}× ${(c.usage || []).join('/')}`)).join('')}</div></div>
  <div class="section"><h3>Contraste (pares reales)</h3>${pairs}</div>
  <div class="section"><h3>Tipografías</h3>${fonts}</div>
  <div class="section"><h3>Escala tipográfica</h3>${typeRows}</div>
  ${faceItems.length ? `<div class="section"><h3>@font-face <span class="n">${faceItems.length}</span></h3>${listHtml(faceItems, 10)}</div>` : ''}
  <div class="section"><h3>Radios</h3><div class="tokens-row">${ds.radius.map((r) => `<div class="tok-box"><div style="border-radius:${Math.min(r.px, 999)}px"></div>${r.name} ${r.px}</div>`).join('') || '<span class="meta">—</span>'}</div></div>
  <div class="section"><h3>Sombras</h3><div class="tokens-row">${ds.shadows.map((s) => `<div class="tok-box sh" title="${esc(s.value)}" data-act="copytext" data-text="${esc(s.value)}"><div style="box-shadow:${esc(s.value)}"></div>${s.name}</div>`).join('') || '<span class="meta">—</span>'}</div></div>
  <div class="section"><h3>Degradados</h3><div class="swatches">${ds.gradients.map((g) => `<div class="sw" data-act="copytext" data-text="${esc(g)}" title="${esc(g)}"><div class="c" style="background:${esc(g)}"></div><div class="l">copiar</div></div>`).join('') || '<span class="meta">—</span>'}</div></div>
  <div class="section"><h3>Movimiento</h3><div class="chips">${ds.durations.map((d) => `<span class="chip">${esc(d.value)} <i>${d.count}×</i></span>`).join('')}${ds.easings.map((e) => `<span class="chip" data-act="copytext" data-text="${esc(e.value)}" style="cursor:pointer">${esc(e.value)} <i>${e.count}×</i></span>`).join('')}</div></div>
  ${ds.cssVars.length ? `<div class="section"><h3>Variables CSS del sitio <span class="n">${ds.cssVars.length}</span></h3>${listHtml([{ title: `${ds.cssVars.length} custom properties en :root`, code: `:root {\n${ds.cssVars.map((v) => `  ${v.name}: ${v.value};`).join('\n')}\n}`, lang: 'css' }])}</div>` : ''}
  <div class="section"><h3>Exportar design system</h3><div class="export-grid">${exportsBtns}</div><p class="meta" style="margin-top:6px">Clic = descargar · Mayús+clic = copiar</p></div>`;
}

function renderAssets() {
  if (!S.data) return emptyState();
  const A = S.data.assets;
  const fonts = [...new Map(S.data.design.fontFaces.filter((f) => f.srcs.length).map((f) => [f.srcs[0], f])).values()];
  const models = S.data.resources.filter((r) => /\.(glb|gltf|riv|splinecode|usdz|hdr|lottie)(\?|$)/i.test(r.url));
  const lotties = S.anim?.sections.find((s) => s.id === 'lottie')?.items || [];
  const tabs = [['images', `Imágenes ${A.images.length}`], ['svg', `SVG ${A.svgs.length}`], ['video', `Vídeo ${A.videos.length}`], ['fonts', `Fuentes ${fonts.length}`], ['other', `Lottie / 3D ${lotties.length + models.length}`]];
  let body = '';
  if (sub.assets === 'images') {
    body = `<div class="agrid">${A.images.map((i) => {
      const id = R({ url: i.url });
      const name = i.url.startsWith('data:') ? 'data-uri' : i.url.split('/').pop().split('?')[0];
      return `<div class="asset" data-act="dlasset" data-id="${id}" title="${esc(i.url)}\n${i.kind}${i.w ? ` · ${i.w}×${i.h}` : ''}"><img loading="lazy" src="${esc(i.url)}" alt=""><span class="cap">${esc(name)}</span></div>`;
    }).join('')}</div>`;
  } else if (sub.assets === 'svg') {
    body = `<div class="agrid">${A.svgs.map((s) => {
      const markup = s.markup.includes('xmlns') ? s.markup : s.markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
      const id = R({ text: markup, name: `${slug(s.symbol || s.el || 'icon').slice(0, 40)}.svg` });
      return `<div class="asset" data-act="svg" data-id="${id}" title="Clic: copiar SVG · Mayús+clic: descargar\n${esc(s.el || '')}"><img loading="lazy" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}" alt="" style="width:60%;height:60%;color:#fff"><span class="cap">${s.w ? `${s.w}×${s.h}` : esc(s.symbol || 'svg')}</span></div>`;
    }).join('')}</div>`;
  } else if (sub.assets === 'video') {
    body = `<div class="agrid">${A.videos.map((v) => {
      const id = R({ url: v.srcs[0] });
      return `<div class="asset" data-act="dlasset" data-id="${id}" title="${esc(v.srcs.join('\n'))}">${v.poster ? `<img src="${esc(v.poster)}" alt="">` : `<video src="${esc(v.srcs[0] || '')}" muted preload="metadata"></video>`}<span class="cap">${esc((v.srcs[0] || '').split('/').pop())}</span></div>`;
    }).join('') || '<div class="meta">Sin vídeos.</div>'}</div>`;
  } else if (sub.assets === 'fonts') {
    body = fonts.map((f) => {
      const id = R({ url: f.srcs.find((s) => /woff2/.test(s)) || f.srcs[0] });
      return `<div class="card font-card"><div class="meta"><b>${esc(f.family)}</b> ${esc(f.weight || '')} ${esc(f.style || '')}</div><div class="sample" style="font-family:'${esc(f.family)}';font-weight:${esc(f.weight || 400)}">Aa Bb Cc 123</div><button class="btn sm" data-act="dlasset" data-id="${id}">Descargar ${esc((f.srcs[0] || '').split('.').pop().split('?')[0])}</button></div>`;
    }).join('') || '<div class="meta">Sin @font-face.</div>';
  } else {
    body = listHtml([...lotties, ...models.map((m) => ({ title: m.url.split('/').pop(), subtitle: m.url, download: { url: m.url } }))]) || '<div class="meta">Sin Lottie ni modelos 3D.</div>';
  }
  return `<div class="sub-tabs">${tabs.map(([id, t]) => `<button data-act="sub" data-sub="assets" data-val="${id}" class="${sub.assets === id ? 'on' : ''}">${t}</button>`).join('')}</div>
  <div class="row" style="margin-bottom:10px"><button class="btn sm" data-act="zip-assets">Descargar assets (.zip)</button></div>${body}`;
}

function renderInspect() {
  const head = `<div class="row" style="margin-bottom:12px"><button class="btn ${inspecting ? 'on' : ''}" data-act="inspect">${inspecting ? 'Inspector activo · Esc para salir' : 'Activar inspector'}</button></div>`;
  if (!S.picks.length) return head + `<div class="empty"><div class="big">◎</div><p>Activa el inspector, pasa el ratón por la página para medir y haz clic para capturar el elemento como componente: HTML + todo su CSS (incl. :hover, media queries, @keyframes, fuentes y variables).</p><p style="font-size:12px">Atajo: Alt+Shift+X · ↑ selecciona el padre</p></div>`;
  return head + S.picks.map((p, i) => {
    const id = R(p);
    const bm = p.box;
    const ty = p.typography;
    return `<div class="card pick" data-id="${id}">
      <h4 title="${esc(p.selector)}">${esc(p.label)}</h4>
      <div class="sub">${bm.width}×${bm.height}px · ${p.rules.length} reglas CSS · ${p.stateRules.length} estados · ${p.keyframes.length} @keyframes · ${p.animations.length} animaciones</div>
      <div class="row" style="margin-bottom:8px">
        <button class="btn sm" data-act="pk-component">Copiar componente</button>
        <button class="btn sm" data-act="pk-html">HTML</button>
        <button class="btn sm" data-act="pk-css">CSS</button>
        <button class="btn sm" data-act="pk-preview">Vista previa</button>
        <button class="btn sm" data-act="pk-dl">↓ .html</button>
        <button class="btn sm" data-act="pk-hl">◎</button>
        <button class="btn sm" data-act="pk-del" title="Quitar">✕</button>
      </div>
      ${i === 0 ? `
      <div class="boxmodel"><div class="m">margin ${bm.margin.join(' ')}<div class="b">border ${bm.border.join(' ')}<div class="p">padding ${bm.padding.join(' ')}<div class="c">${bm.width} × ${bm.height}</div></div></div></div></div>
      <dl class="kv">${Object.entries(ty).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      ${p.colors.fg ? `<div class="pair" style="background:${p.colors.bg};color:${p.colors.fg};margin-top:8px"><b>Aa</b> ${p.colors.fg} / ${p.colors.bg}<span class="r">${p.colors.ratio}:1</span></div><div class="row" style="margin:4px 0 8px"><span class="aa ${p.colors.aa ? 'ok' : 'bad'}">AA ${p.colors.aa ? '✓' : '✗'}</span><span class="aa ${p.colors.aaLarge ? 'ok' : 'bad'}">AA grande ${p.colors.aaLarge ? '✓' : '✗'}</span></div>` : ''}
      <dl class="kv">${Object.entries({ ...p.layout, ...p.visual }).filter(([, v]) => v && !/^(none|normal|auto|static|0s|all 0s ease 0s|visible|rgba\(0, 0, 0, 0\))$/.test(v)).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      <div style="margin-top:10px">${listHtml([
        p.stateRules.length && { title: `Estados :hover / :focus (${p.stateRules.length})`, code: prettyCss(p.stateRules.join('\n\n')), lang: 'css' },
        p.keyframes.length && { title: `@keyframes (${p.keyframes.length})`, code: prettyCss(p.keyframes.join('\n\n')), lang: 'css' },
        p.animations.length && { title: `Animaciones activas (${p.animations.length})`, code: p.animations.map((a) => `// ${a.type} ${a.name} → ${a.target}\n${a.keyframes ? `el.animate(${JSON.stringify(a.keyframes, null, 2)}, ${JSON.stringify(a.timing, null, 2)});` : ''}`).join('\n\n'), lang: 'js' },
        { title: `CSS completo (${bytes(p.css.length)})`, code: prettyCss(p.css), lang: 'css' },
        { title: `HTML (${bytes(p.html.length)})`, code: p.html, lang: 'html' },
      ].filter(Boolean), 10)}</div>` : ''}
    </div>`;
  }).join('');
}

// ------------------------------------------------------------------ responsive
const parseWidths = (s) => [...new Set(String(s || '').split(/[^\d]+/).map(Number).filter((n) => n >= 240 && n <= 2560))].sort((a, b) => a - b);

// the 5 sizes of the Responsive tab (also used by the site crawl); width and on/off are saved in chrome.storage
const RESP_SIZES = [
  { id: 'mobile', name: 'Móvil', hint: 'iPhone y Android', w: '375', on: true, icon: '<rect x="7" y="2.5" width="10" height="19" rx="2.2"/><path d="M11 18.6h2"/>' },
  { id: 'tablet', name: 'Tablet', hint: 'iPad en vertical', w: '768', on: true, icon: '<rect x="4.5" y="2.5" width="15" height="19" rx="2"/><path d="M11 18.6h2"/>' },
  { id: 'desktop', name: 'Escritorio', hint: 'portátil y monitor', w: '1440', on: true, icon: '<rect x="3" y="3.5" width="18" height="12" rx="1.6"/><path d="M12 15.5v4.5M8.5 20h7"/>' },
  { id: 'wide', name: 'Pantalla ancha', hint: 'monitor Full HD o más', w: '1920', on: true, icon: '<rect x="1.5" y="5" width="21" height="10" rx="1.6"/><path d="M12 15v4.5M8.5 19.5h7"/>' },
  { id: 'custom', name: 'Personalizado', hint: 'uno o varios anchos', w: '', on: false, icon: '<path d="M3 6v12M21 6v12M6.5 12h11M9.5 9 6.5 12l3 3M14.5 9l3 3-3 3"/>' },
];
let respSizes = RESP_SIZES.map((d) => ({ ...d }));
chrome.storage.local.get('respSizes').then(({ respSizes: saved }) => {
  if (!Array.isArray(saved)) return;
  respSizes = RESP_SIZES.map((d) => {
    const x = saved.find((v) => v.id === d.id);
    return x ? { ...d, w: String(x.w ?? d.w), on: !!x.on } : { ...d };
  });
  if (currentTab === 'responsive') renderAll();
});
const saveSizes = () => chrome.storage.local.set({ respSizes: respSizes.map(({ id, w, on }) => ({ id, w, on })) });
const activeWidths = () => parseWidths(respSizes.filter((v) => v.on).map((v) => v.w).join(','));
const sizeIcon = (v) => `<svg viewBox="0 0 24 24" aria-hidden="true">${v.icon}</svg>`;
const sizeOf = (width) => respSizes.find((v) => parseWidths(v.w).includes(width));
function updateRespBtn() {
  const btn = view.querySelector('[data-act="resp-run"]');
  if (!btn) return;
  const n = activeWidths().length;
  btn.disabled = !n;
  btn.textContent = n ? `Capturar ${n} tamaño${n === 1 ? '' : 's'}` : 'Activa al menos un tamaño';
}

function cssTexts(sess = S) {
  if (!sess.code) return [];
  return [...sess.code.files.filter((f) => f.kind === 'css').map((f) => f.text), ...sess.data.stylesheets.filter((s) => /adopted/.test(s.kind)).map((s) => s.text)];
}

async function runResponsive() {
  leaveHistoryView();
  if (isRestricted(S.url)) return setStatus('Chrome no permite capturar esta página.', 'err');
  if (!S.data) await capture();
  if (!S.data) return;
  const bp = (S.bp ||= detectBreakpoints(cssTexts()));
  const widths = activeWidths();
  if (!widths.length) return setStatus('Activa al menos un tamaño en Responsive.', 'err');
  S.respWidths = widths;
  const screenshots = $('#respShots') ? $('#respShots').checked : true;
  const btn = document.querySelector('[data-act="resp-run"]');
  if (btn) btn.disabled = true;
  $('#btnCapture').disabled = true;
  try {
    await inject('content/collector.js');
    const results = await captureResponsive(tabId, widths, { screenshots, conditions: bp.conditions.map((c) => c.condition), runInPage: (fn, ...a) => page(fn, ...a) }, (m) => setStatus(m, 'busy'));
    const report = analyzeResponsive(results, bp);
    const files = responsiveFiles(results, report, S.data.meta);
    for (const r of results) {
      if (r.screenshot) r.url = URL.createObjectURL(new Blob([Uint8Array.from(atob(r.screenshot), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }));
      delete r.screenshot;
    }
    S.responsive?.results.forEach((r) => r.url && URL.revokeObjectURL(r.url));
    S.responsive = { results, report, files };
    persist();
    setStatus(`Responsive listo · ${widths.length} anchos · ${report.changes.length} elementos cambian · ${report.media.length} media queries`);
    currentTab = 'responsive';
  } catch (e) {
    setStatus(`Error en responsive: ${e.message || e}`, 'err');
  } finally {
    $('#btnCapture').disabled = false;
    renderAll();
  }
}

function renderResponsive() {
  const bp = S.code ? (S.bp ||= detectBreakpoints(cssTexts())) : null;
  const n = activeWidths().length;
  const rows = respSizes
    .map((v) => {
      const custom = v.id === 'custom';
      return `<div class="rs-row${v.on ? '' : ' off'}" data-row="${v.id}">
      <label class="rs-main" for="rsw-${v.id}"><span class="rs-ic">${sizeIcon(v)}</span><span class="rs-name"><b>${esc(v.name)}</b><i>${esc(v.hint)}</i></span></label>
      <span class="rs-w${custom ? ' wide' : ''}"><input type="text" inputmode="numeric" data-size-w="${v.id}" value="${esc(v.w)}" placeholder="${custom ? '810, 1200' : ''}" aria-label="Ancho de ${esc(v.name)} en px" title="Ancho en px (240–2560)${custom ? '; varios separados por coma' : ''}"><em>px</em></span>
      <input type="checkbox" class="switch" id="rsw-${v.id}" data-size="${v.id}" ${v.on ? 'checked' : ''} aria-label="Capturar ${esc(v.name)}">
    </div>`;
    })
    .join('');
  const control = `<div class="card" style="padding:10px;margin-bottom:14px">
    <div class="meta" style="margin-bottom:8px">Emula cada ancho como el modo dispositivo de DevTools, recorre la página entera, hace una captura de pantalla completa y compara layout, tipografía y animaciones. Chrome muestra un aviso de depuración mientras dura.</div>
    <div class="meta"><b>Tamaños</b> · el alto se ajusta solo; el recorrido del sitio usa los mismos</div>
    <div class="rs-list">${rows}</div>
    ${bp?.values.length ? `<div class="meta" style="margin:-2px 0 6px">Cortes de su CSS (clic para añadirlo a Personalizado):</div><div class="chips" style="margin-bottom:8px">${bp.values.slice(0, 24).map((v) => `<span class="chip" data-act="resp-add" data-px="${v.px}" style="cursor:pointer">${v.px} <i>${v.kinds.join('/')} ${v.count}×</i></span>`).join('')}</div>` : !bp ? '<div class="meta" style="margin-bottom:8px">Los cortes de la web se detectan al capturar.</div>' : ''}
    <label class="opt"><input type="checkbox" id="respShots" checked> <span><b>Capturas de pantalla</b> de la página completa en cada ancho</span></label>
    <button class="btn primary" data-act="resp-run" style="width:100%;margin-top:6px" ${n ? '' : 'disabled'}>${n ? `Capturar ${n} tamaño${n === 1 ? '' : 's'}` : 'Activa al menos un tamaño'}</button>
  </div>`;
  const R2 = S.responsive;
  if (!R2) return control;
  const rep = R2.report;
  const cards = R2.results
    .map((r, i) => {
      const s = rep.summary[i];
      const id = R(r);
      return `<div class="card resp-card" data-id="${id}">${r.url ? `<div class="resp-shot" data-act="resp-shot" title="Abrir captura completa"><img src="${r.url}" alt="Captura a ${r.width}px"></div>` : `<div class="meta" style="padding:10px">${esc(r.screenshotError || 'Sin captura')}</div>`}
        <div class="resp-cap"><b>${sizeOf(r.width) ? `${esc(sizeOf(r.width).name)} · ` : ''}${r.width}px</b><br>${s.scrollHeight}px de alto · ${s.visible} visibles · ${s.animations} anim.${s.domChanged ? '<br><span style="color:var(--x-warning)">DOM distinto</span>' : ''}</div></div>`;
    })
    .join('');
  const typo = `<table class="ttable"><thead><tr><th></th>${rep.widths.map((w) => `<th>${w}</th>`).join('')}</tr></thead><tbody>${rep.typography
    .map((t) => `<tr><td>${t.tag}</td>${t.values.map((v) => `<td>${v ? `${parseFloat(v.fontSize)}<i>/${v.lineHeight === 'normal' ? 'n' : parseFloat(v.lineHeight)}</i>` : '—'}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
  const changeItems = rep.changes.map((c) => ({
    title: c.selector,
    subtitle: c.diff.map((d) => d.prop).join(' · '),
    code: c.diff.map((d) => `${d.prop}:\n${rep.widths.map((w, i) => `  ${String(w).padStart(5)}px  ${d.values[i]}`).join('\n')}`).join('\n\n'),
    lang: 'text',
    selector: c.selector.includes('⟶') ? null : c.selector,
  }));
  const mediaItems = rep.media.map((m) => ({ title: `@media ${m.condition}`, subtitle: `${m.rules} reglas · activa en ${rep.widths.filter((_, i) => m.active[i]).join(', ') || '—'}`, code: prettyCss(m.texts.join('\n')), lang: 'css' }));
  return `${control}
  <div class="row" style="margin-bottom:10px"><button class="btn sm" data-act="resp-zip">Descargar responsive (.zip)</button></div>
  <div class="section"><h3>Anchos <span class="n">${rep.widths.length}</span></h3><div class="resp-grid">${cards}</div></div>
  <div class="section"><h3>Tipografía por ancho (px / interlineado)</h3>${typo}</div>
  ${rep.fluid.length ? `<div class="section"><h3>Tipografía fluida</h3>${listHtml([{ title: `clamp() para ${rep.fluid.length} etiquetas`, subtitle: `${rep.widths[0]}px → ${rep.widths[rep.widths.length - 1]}px`, code: rep.fluid.map((f) => f.css).join('\n'), lang: 'css' }])}</div>` : ''}
  ${rep.animOnly.length ? `<div class="section"><h3>Animaciones según el ancho <span class="n">${rep.animOnly.length}</span></h3>${listHtml(rep.animOnly.map((a) => ({ title: a.name, subtitle: `solo en ${a.widths.join(', ')}px` })), 15)}</div>` : ''}
  <div class="section"><h3>Qué cambia entre tamaños <span class="n">${rep.changes.length}</span></h3>${listHtml(changeItems, 25) || '<div class="meta">Nada relevante.</div>'}</div>
  <div class="section"><h3>Media queries <span class="n">${rep.media.length}</span></h3>${listHtml(mediaItems, 15) || '<div class="meta">El CSS no usa media queries de ancho.</div>'}</div>`;
}

// ------------------------------------------------------------------ history (IndexedDB)
let liveS = null; // the live session while a saved one is being viewed
const historyOn = () => $('#optHistory')?.checked !== false;
let persistT;

function storable(sess) {
  return {
    url: sess.url,
    data: sess.data,
    code: sess.code,
    anim: sess.anim,
    ds: sess.ds,
    recording: sess.recording,
    picks: sess.picks,
    errors: sess.errors,
    bp: sess.bp,
    respWidths: sess.respWidths,
    responsive: sess.responsive ? { report: sess.responsive.report, files: sess.responsive.files, results: sess.responsive.results.map(({ url, ...r }) => r) } : null,
  };
}

function statsOf(sess) {
  const c = sess.code;
  return {
    files: c.files.length,
    sources: c.sources.length,
    anims: sess.anim.count,
    keyframes: sess.data.animations.keyframes.length,
    images: sess.data.assets.images.length,
    picks: sess.picks.length,
    widths: sess.responsive?.report.widths.length || 0,
    bytes: c.files.reduce((s, f) => s + (f.size || 0), 0) + c.sources.reduce((s, f) => s + (f.size || 0), 0) + (sess.data.html.rendered?.length || 0),
  };
}

async function saveSession(sess, extra = {}) {
  sess.historyId ||= crypto.randomUUID();
  const meta = {
    id: sess.historyId,
    kind: 'page',
    url: sess.data.meta.url,
    host: sess.data.meta.host,
    title: sess.data.meta.title,
    favicon: sess.data.meta.favicon,
    capturedAt: sess.data.meta.capturedAt,
    savedAt: new Date().toISOString(),
    stats: statsOf(sess),
    ...extra,
  };
  await saveEntry(meta, storable(sess));
  return meta;
}

function persist(sess = S) {
  if (!historyOn() || !sess?.data || sess.fromHistory) return;
  clearTimeout(persistT);
  persistT = setTimeout(() => saveSession(sess).catch((e) => console.warn('XXCRA99R historial', e)), 700);
}

function restore(saved, meta) {
  const sess = { ...newSession(saved.url), ...saved, historyId: meta.id, fromHistory: meta };
  sess.picks ||= [];
  if (sess.responsive) {
    for (const r of sess.responsive.results) {
      const f = sess.responsive.files.find((x) => x.path === `responsive/${r.width}px/screenshot.jpg`);
      if (f) r.url = URL.createObjectURL(new Blob([f.data], { type: 'image/jpeg' }));
    }
  }
  return sess;
}

async function openSaved(id) {
  const [meta, saved] = await Promise.all([getMeta(id), getSession(id)]);
  if (!saved) return toast('Esa captura ya no existe');
  if (!S.fromHistory) liveS = S;
  S = restore(saved, meta);
  currentTab = 'summary';
  setStatus(`Viendo captura guardada de ${hostOf(meta.url)}`);
  renderAll();
  loadFonts();
}

function leaveHistoryView() {
  if (!S.fromHistory) return;
  S = liveS || cache.get(tabId) || newSession(S.url);
  liveS = null;
}

const hist = { list: null, usage: 0, confirm: null, open: new Set() };
async function loadHistory() {
  try {
    [hist.list, hist.usage] = await Promise.all([listEntries(), usage()]);
  } catch (e) {
    hist.list = [];
    setStatus(`Historial: ${e.message || e}`, 'err');
  }
  if (currentTab === 'history') renderAll();
}

function histRow(m, child = false) {
  const date = new Date(m.capturedAt || m.savedAt).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' });
  const st = m.stats || {};
  const confirming = hist.confirm === m.id;
  let path = '';
  try {
    path = new URL(m.url).pathname;
  } catch {}
  const chips =
    m.kind === 'site'
      ? `<span class="chip">${st.pages || 0} páginas</span>${st.failed ? `<span class="chip">${st.failed} con error</span>` : ''}`
      : `<span class="chip">${st.files ?? 0} archivos</span><span class="chip">${st.anims ?? 0} anim.</span>${st.widths ? `<span class="chip">${st.widths} anchos</span>` : ''}${st.picks ? `<span class="chip">${st.picks} comp.</span>` : ''}<span class="chip"><i>${bytes(st.bytes || 0)}</i></span>`;
  const actions =
    m.kind === 'site'
      ? `<button class="btn sm" data-act="h-pages" data-hid="${m.id}">${hist.open.has(m.id) ? 'Ocultar' : 'Páginas'}</button><button class="btn sm" data-act="h-sitezip" data-hid="${m.id}">ZIP sitio</button>`
      : `<button class="btn sm" data-act="h-open" data-hid="${m.id}">Ver</button><button class="btn sm" data-act="h-zip" data-hid="${m.id}">ZIP</button>`;
  return `<div class="card hist-row${child ? ' child' : ''}">
    <div class="hist-top">
      ${m.kind === 'site' ? '<span class="hist-ico">▦</span>' : m.favicon ? `<img class="hist-fav" src="${esc(m.favicon)}" alt="">` : '<span class="hist-ico">◻</span>'}
      <div class="hist-t"><b title="${esc(m.url)}">${esc(m.title || m.host)}</b><span>${esc(child ? path || '/' : `${m.host || ''}${m.kind === 'site' ? '' : path}`)} · ${date}</span></div>
    </div>
    <div class="chips" style="margin:6px 0">${chips}</div>
    <div class="row">${actions}${child ? '' : `<button class="btn sm ${confirming ? 'danger' : ''}" data-act="h-del" data-hid="${m.id}">${confirming ? '¿Borrar? Clic otra vez' : 'Borrar'}</button>`}</div>
  </div>`;
}

function renderHistory() {
  const on = historyOn();
  if (!hist.list) return `<div class="empty"><p>Cargando historial…</p></div>`;
  const top = hist.list.filter((m) => !m.crawlId);
  const head = `<div class="card" style="padding:10px;margin-bottom:12px">
    <div class="meta">${on ? 'Cada captura se guarda sola en este navegador (no sale de tu equipo). Puedes cerrar el panel o Chrome sin perderla.' : '<b style="color:var(--x-warning)">El guardado automático está desactivado</b> en Opciones: las capturas nuevas se pierden al cerrar el panel.'}</div>
    <div class="row" style="margin-top:8px;align-items:center"><span class="meta">${top.length} ${top.length === 1 ? 'captura' : 'capturas'} · ${bytes(hist.usage)} usados</span>
    ${top.length ? `<button class="btn sm ${hist.confirm === 'all' ? 'danger' : ''}" data-act="h-clear" style="margin-left:auto">${hist.confirm === 'all' ? '¿Borrar todo? Clic otra vez' : 'Borrar todo'}</button>` : ''}</div>
  </div>`;
  if (!top.length) return head + `<div class="empty"><div class="big">∅</div><p>Aún no hay capturas guardadas.</p></div>`;
  return (
    head +
    top
      .map((m) => {
        let out = histRow(m);
        if (m.kind === 'site' && hist.open.has(m.id)) {
          const kids = (m.pageIds || []).map((id) => hist.list.find((x) => x.id === id)).filter(Boolean);
          out += `<div class="hist-kids">${kids.map((k) => histRow(k, true)).join('') || '<div class="meta">Sin páginas guardadas.</div>'}</div>`;
        }
        return out;
      })
      .join('')
  );
}

// ------------------------------------------------------------------ multi-page (site) capture
const crawl = { pages: null, checked: new Set(), discovering: false, running: false, cancel: false, tabId: null, results: [], sessions: [], siteId: null, origin: null, host: null, filter: '', expanded: new Set(), sitemapCount: 0 };

async function siteDiscover() {
  leaveHistoryView();
  if (isRestricted(S.url)) return setStatus('Abre una página normal del sitio que quieres recorrer.', 'err');
  crawl.discovering = true;
  renderAll();
  try {
    setStatus('Leyendo los enlaces de la página…', 'busy');
    await inject('content/collector.js');
    const links = (await page('links')) || [];
    const { pages, sitemapCount } = await discoverPages(S.url, links, (m) => setStatus(m, 'busy'));
    Object.assign(crawl, { pages, sitemapCount, origin: new URL(S.url).origin, host: hostOf(S.url), results: [], sessions: [], siteId: null, expanded: new Set() });
    crawl.checked = new Set(pages.filter((p) => p.main).map((p) => p.url));
    setStatus(`${pages.length} páginas encontradas${sitemapCount ? ` (${sitemapCount} en el sitemap)` : ' (sin sitemap: solo enlaces de la página)'} · ${crawl.checked.size} principales marcadas`);
  } catch (e) {
    setStatus(`No se pudieron descubrir páginas: ${e.message || e}`, 'err');
  } finally {
    crawl.discovering = false;
    renderAll();
  }
}

function navigateAndWait(tid, url, timeout = 45000) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(t);
      resolve();
    };
    const onUpd = (id, info) => {
      if (id === tid && info.status === 'complete') finish();
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    const t = setTimeout(finish, timeout);
    chrome.tabs.update(tid, { url }).catch(finish);
  });
}

// Moves the real mouse (DevTools Input domain) over links, buttons and :hover targets while the recorder runs,
// so hover transitions, Framer/Webflow hover variants and cursor-follow effects end up in the recording.
async function hoverPass(tid, progress, { max = 28, dwell = 650 } = {}) {
  const info = await pageIn(tid, 'hoverTargets', { max });
  if (!info?.count) return 0;
  const target = { tabId: tid };
  await chrome.debugger.attach(target, '1.3');
  const move = (x, y) => chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' });
  let last = { x: 2, y: 2 };
  let done = 0;
  try {
    for (let i = 0; i < info.count; i++) {
      if (crawl.cancel) break;
      progress(`Pasando el ratón ${i + 1}/${info.count}…`);
      const r = await pageIn(tid, 'hoverPrep', i);
      if (!r) continue;
      // glide in a few steps so mouseenter/leave and cursor-follow effects fire like with a real mouse
      for (let k = 1; k <= 4; k++) {
        await move(Math.round(last.x + ((r.x - last.x) * k) / 4), Math.round(last.y + ((r.y - last.y) * k) / 4));
        await sleep(16);
      }
      last = r;
      await sleep(dwell);
      done++;
    }
    await move(1, 1);
    await sleep(400);
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
  return done;
}

async function capturePageInTab(tid, url, o, progress) {
  progress('Cargando…');
  await navigateAndWait(tid, url);
  await sleep(1800);
  const tab = await chrome.tabs.get(tid);
  if (isRestricted(tab.url)) throw new Error('Chrome no permite capturar esta página');
  if (hostOf(tab.url).replace(/^www\./, '') !== crawl.host.replace(/^www\./, '')) throw new Error(`Redirigida a otro sitio (${hostOf(tab.url)})`);
  await injectIn(tid, 'content/collector.js');
  let recording = null;
  if (o.record) await pageIn(tid, 'recStart');
  progress('Recorriendo la página con scroll…');
  // slower while recording, so scroll-triggered animations finish before the next step
  await pageIn(tid, 'autoScroll', o.record ? { step: 0.5, delay: 450, max: 120 } : {});
  if (o.record && o.hover) {
    try {
      await hoverPass(tid, progress);
    } catch (e) {
      console.warn('hover pass', e);
    }
  }
  if (o.record) recording = await pageIn(tid, 'recStop');
  const sess = newSession(tab.url);
  Object.assign(sess, await runPipeline(tid, { recording, progress, debuggerMode: o.debuggerMode, sourceMaps: opts.sourceMaps }));
  if (o.responsive) {
    const bp = (sess.bp = detectBreakpoints(cssTexts(sess)));
    const widths = activeWidths().length ? activeWidths() : suggestWidths(bp);
    const results = await captureResponsive(tid, widths, { screenshots: true, conditions: bp.conditions.map((c) => c.condition), runInPage: (fn, ...a) => pageIn(tid, fn, ...a) }, progress);
    const report = analyzeResponsive(results, bp);
    sess.responsive = { results, report, files: responsiveFiles(results, report, sess.data.meta) };
    results.forEach((r) => delete r.screenshot);
  }
  return sess;
}

const SITE_DEFAULTS = { debuggerMode: true, deep: true, record: true, hover: true, responsive: false };
const siteOptsFromUi = () => ({ debuggerMode: $('#siteDbg').checked, deep: $('#siteDeep').checked, record: $('#siteRec').checked, hover: $('#siteHover').checked, responsive: $('#siteResp').checked });

async function siteRun() {
  const urls = crawl.pages.filter((p) => crawl.checked.has(p.url) && !p.unsafe).map((p) => p.url);
  if (!urls.length) return toast('Marca al menos una página');
  const o = siteOptsFromUi();
  chrome.storage.local.set({ siteOpts: o });
  Object.assign(crawl, { running: true, cancel: false, results: urls.map((url) => ({ url, status: 'pendiente' })), sessions: [], siteId: crypto.randomUUID() });
  const origTab = tabId;
  const t0 = Date.now();
  let hadDeep = false;
  renderAll();
  try {
    const origins = (await chrome.runtime.sendMessage({ type: 'scraper:deep-get' })) || [];
    hadDeep = origins.includes(crawl.origin);
    if (o.deep && !hadDeep) await chrome.runtime.sendMessage({ type: 'scraper:deep-set', origin: crawl.origin, enabled: true });
    const win = await chrome.windows.getCurrent();
    const tab = await chrome.tabs.create({ url: 'about:blank', active: true, windowId: win.id, openerTabId: origTab });
    crawl.tabId = tab.id;
    for (const [i, r] of crawl.results.entries()) {
      if (crawl.cancel) {
        r.status = 'omitida';
        continue;
      }
      r.status = 'capturando';
      renderSiteProgress();
      try {
        const sess = await capturePageInTab(crawl.tabId, r.url, o, (m) => {
          r.msg = m;
          setStatus(`[${i + 1}/${urls.length}] ${m}`, 'busy');
          renderSiteProgress();
        });
        r.title = sess.data.meta.title;
        r.stats = statsOf(sess);
        if (historyOn()) r.historyId = (await saveSession(sess, { crawlId: crawl.siteId })).id;
        else crawl.sessions[i] = sess;
        r.status = 'ok';
        r.msg = '';
      } catch (e) {
        r.status = 'error';
        r.msg = String(e.message || e);
      }
      renderSiteProgress();
    }
    const ok = crawl.results.filter((r) => r.status === 'ok');
    if (historyOn() && ok.length) {
      await saveEntry(
        {
          id: crawl.siteId,
          kind: 'site',
          url: crawl.origin,
          host: crawl.host,
          title: `${crawl.host} · ${ok.length} páginas`,
          capturedAt: new Date().toISOString(),
          pageIds: ok.map((r) => r.historyId),
          stats: { pages: ok.length, failed: crawl.results.filter((r) => r.status === 'error').length, bytes: ok.reduce((s, r) => s + (r.stats?.bytes || 0), 0) },
        },
        null
      );
    }
    setStatus(`Sitio listo · ${ok.length}/${urls.length} páginas en ${Math.round((Date.now() - t0) / 1000)} s${crawl.cancel ? ' (detenido)' : ''}`);
  } catch (e) {
    setStatus(`Error en el recorrido: ${e.message || e}`, 'err');
  } finally {
    crawl.running = false;
    if (o.deep && !hadDeep) await chrome.runtime.sendMessage({ type: 'scraper:deep-set', origin: crawl.origin, enabled: false }).catch(() => {});
    if (crawl.tabId) await chrome.tabs.remove(crawl.tabId).catch(() => {});
    crawl.tabId = null;
    await chrome.tabs.update(origTab, { active: true }).catch(() => {});
    renderAll();
  }
}

// merged view of several pages, for site-wide tokens and DESIGN.md
function mergeLists(lists, limit = 120) {
  const m = new Map();
  for (const list of lists)
    for (const it of list || []) {
      const e = m.get(it.value) || { value: it.value, count: 0 };
      e.count += it.count || 0;
      for (const [k, v] of Object.entries(it)) if (Array.isArray(v)) e[k] = [...new Set([...(e[k] || []), ...v])].slice(0, 20);
      m.set(it.value, e);
    }
  return [...m.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}
const uniqBy = (arr, key) => [...new Map(arr.filter(Boolean).map((x) => [key(x), x])).values()];

function mergeSiteData(sessions, host, origin) {
  const D = sessions.map((s) => s.data);
  const dz = (k) => mergeLists(D.map((d) => d.design[k]));
  return {
    ...D[0],
    meta: { ...D[0].meta, url: origin, host, title: `${host} — sitio (${D.length} páginas)`, capturedAt: new Date().toISOString() },
    libraries: uniqBy(D.flatMap((d) => d.libraries), (l) => l.name),
    design: {
      cssVars: uniqBy(D.flatMap((d) => d.design.cssVars), (v) => v.name),
      colors: dz('colors'),
      textColors: dz('textColors'),
      bgColors: dz('bgColors'),
      borderColors: dz('borderColors'),
      contrastPairs: dz('contrastPairs'),
      fonts: dz('fonts'),
      fontFaces: uniqBy(D.flatMap((d) => d.design.fontFaces), (f) => f.cssText),
      fontSizes: dz('fontSizes'),
      fontWeights: dz('fontWeights'),
      lineHeights: dz('lineHeights'),
      letterSpacings: dz('letterSpacings'),
      radii: dz('radii'),
      shadows: dz('shadows'),
      gradients: dz('gradients'),
      spacing: dz('spacing'),
    },
    animations: {
      ...D[0].animations,
      keyframes: uniqBy(D.flatMap((d) => d.animations.keyframes), (k) => k.cssText),
      animatedRules: uniqBy(D.flatMap((d) => d.animations.animatedRules), (r) => r.cssText),
      stateRules: uniqBy(D.flatMap((d) => d.animations.stateRules), (r) => r.cssText),
      scrollDriven: uniqBy(D.flatMap((d) => d.animations.scrollDriven), (r) => r.cssText),
      viewTransitions: uniqBy(D.flatMap((d) => d.animations.viewTransitions), (r) => r.cssText),
      properties: uniqBy(D.flatMap((d) => d.animations.properties), (r) => r.cssText),
      running: D.flatMap((d) => d.animations.running).slice(0, 2000),
      libraryData: Object.assign({}, ...D.map((d) => d.animations.libraryData).reverse()),
      motionTokens: { durations: mergeLists(D.map((d) => d.animations.motionTokens.durations), 40), easings: mergeLists(D.map((d) => d.animations.motionTokens.easings), 40) },
    },
    assets: {
      images: uniqBy(D.flatMap((d) => d.assets.images), (i) => i.url),
      svgs: uniqBy(D.flatMap((d) => d.assets.svgs), (s) => s.markup),
      videos: uniqBy(D.flatMap((d) => d.assets.videos), (v) => v.srcs.join()),
      audio: uniqBy(D.flatMap((d) => d.assets.audio), (a) => a.src),
      iframes: uniqBy(D.flatMap((d) => d.assets.iframes), (f) => f.src),
    },
  };
}

// run a synchronous exporter as if `sess` were the current session
function withSession(sess, fn) {
  const prev = S;
  S = sess;
  try {
    return fn();
  } finally {
    S = prev;
  }
}

async function loadSiteSessions(source) {
  // source: crawl results in memory, or a saved site entry
  if (source === 'current') {
    const out = [];
    for (const [i, r] of crawl.results.entries()) {
      if (r.status !== 'ok') continue;
      if (crawl.sessions[i]) out.push(crawl.sessions[i]);
      else if (r.historyId) {
        const saved = await getSession(r.historyId);
        if (saved) out.push(restore(saved, { id: r.historyId, capturedAt: new Date().toISOString() }));
      }
    }
    return { sessions: out, host: crawl.host, origin: crawl.origin };
  }
  const meta = await getMeta(source);
  const out = [];
  for (const id of meta?.pageIds || []) {
    const [pm, saved] = await Promise.all([getMeta(id), getSession(id)]);
    if (saved) out.push(restore(saved, pm));
  }
  return { sessions: out, host: meta?.host, origin: meta?.url };
}

async function buildSiteZip(source = 'current', { withAssets = opts.assets } = {}) {
  const { sessions, host, origin } = await loadSiteSessions(source);
  if (!sessions.length) throw new Error('No hay páginas capturadas');
  const zip = new ZipWriter();
  const root = `${slug(host)}-sitio-xxcra99r`;
  const put = (p, c) => zip.add(`${root}/${p}`, c);
  const shared = new Map();
  const srcSeen = new Set();
  const rows = [];
  const PAGE_ONLY = /^(html|css\/(inline|constructed|devtools)|js\/(inline|inline-devtools|eval))\//;
  sessions.forEach((sess, i) => {
    let pth = '/';
    try {
      pth = new URL(sess.data.meta.url).pathname;
    } catch {}
    const dir = `pages/${String(i + 1).padStart(2, '0')}-${slug(pth.replace(/\//g, ' ').trim() || 'inicio')}`;
    let sharedCount = 0;
    for (const f of sess.code.files) {
      if (f.url && !PAGE_ONLY.test(f.path)) {
        const h = hashStr(f.text || '');
        const prev = shared.get(f.path);
        if (prev === undefined) {
          shared.set(f.path, h);
          put(`code/${f.path}`, f.text);
          sharedCount++;
          continue;
        }
        if (prev === h) {
          sharedCount++;
          continue;
        }
      }
      put(`${dir}/${f.path}`, f.text);
    }
    for (const s of sess.code.sources)
      if (!srcSeen.has(s.path)) {
        srcSeen.add(s.path);
        put(`sources/${s.path}`, s.text);
      }
    for (const f of sess.anim.files) put(`${dir}/${f.path}`, f.text);
    if (sess.responsive) for (const f of sess.responsive.files) put(`${dir}/${f.path}`, f.data);
    sess.picks.forEach((p, j) => put(`${dir}/components/${String(sess.picks.length - j).padStart(2, '0')}-${slug(p.label)}.html`, p.component));
    withSession(sess, () => {
      put(`${dir}/clone.html`, buildClone());
      put(`${dir}/DESIGN.md`, exportDesignMd(sess.data, sess.ds, sess.anim));
    });
    put(`${dir}/report.json`, JSON.stringify({ ...sess.data, html: undefined }, null, 1));
    rows.push({ dir, sess, sharedCount });
  });

  // site-wide design system + animations
  const merged = mergeSiteData(sessions, host, origin);
  const ds = buildDesignSystem(merged);
  const siteSess = { ...newSession(origin), data: merged, ds, anim: null };
  for (const [p, text] of withSession(siteSess, tokensFiles)) put(p, text);
  put('animations/keyframes.css', merged.animations.keyframes.map((k) => `/* ${k.source} */\n${prettyCss(k.cssText)}`).join('\n\n'));
  put('animations/animated-rules.css', merged.animations.animatedRules.map((r) => `/* ${r.source} */\n${prettyCss(r.cssText)}`).join('\n\n'));
  put('animations/state-rules.css', merged.animations.stateRules.map((r) => prettyCss(r.cssText)).join('\n\n'));

  // map of pages and the links between them
  const urls = new Set(sessions.map((s) => s.data.meta.url));
  const map = sessions.map((s) => ({ url: s.data.meta.url, title: s.data.meta.title, linksTo: [...new Set((s.data.linkInfo || []).map((l) => l.href.split('#')[0]).filter((h) => urls.has(h)))] }));
  put('sitemap.json', JSON.stringify(map, null, 2));
  put(
    'README.md',
    `# ${host} — sitio capturado con XXCRA99R

${origin} · ${new Date().toLocaleString('es')} · ${sessions.length} páginas

| # | página | título | archivos | animaciones | anchos | carpeta |
|---|---|---|---|---|---|---|
${rows.map((r, i) => { const st = statsOf(r.sess); let p = '/'; try { p = new URL(r.sess.data.meta.url).pathname; } catch {} return `| ${i + 1} | \`${p}\` | ${(r.sess.data.meta.title || '').replace(/\|/g, '/')} | ${st.files} | ${st.anims} | ${st.widths || '—'} | \`${r.dir}/\` |`; }).join('\n')}

## Estructura
- \`code/\` — CSS, JS y JSON compartidos entre páginas, guardados una sola vez
- \`sources/\` — archivos fuente originales (source maps) de todo el sitio
- \`pages/NN-nombre/\` — lo propio de cada página: HTML, CSS/JS inline, \`animations/\`, \`responsive/\`, \`components/\`, \`clone.html\`, \`DESIGN.md\`
- \`animations/\` — todos los @keyframes, transiciones y estados :hover del sitio, sin duplicados
- \`tokens/\` + \`DESIGN.md\` — design system del sitio completo (colores y tipografías sumados de todas las páginas)
- \`sitemap.json\` — páginas capturadas y qué enlaza con qué
${withAssets ? '- `assets/` — imágenes, SVG, fuentes, vídeos y modelos 3D de todas las páginas, sin duplicados\n' : ''}`
  );

  if (withAssets) {
    const list = uniqBy(sessions.flatMap((s) => withSession(s, assetList)), (a) => a.url);
    let total = 0;
    let n = 0;
    await pool(list, 6, async (a) => {
      if (total > 600_000_000) return;
      try {
        const { buf, contentType } = await fetchBinary(a.url, a.dir === 'video' ? 80_000_000 : 30_000_000);
        total += buf.byteLength;
        put(`assets/${a.dir}/${urlToPath(a.url, { contentType, fallbackExt: '' })}`, new Uint8Array(buf));
      } catch {}
      if (++n % 10 === 0) setStatus(`Descargando assets del sitio ${n}/${list.length}…`, 'busy');
    });
    merged.assets.svgs.forEach((s, i) => put(`assets/svg/${String(i + 1).padStart(3, '0')}-${slug(s.symbol || s.el || 'svg').slice(0, 40)}.svg`, s.markup.includes('xmlns') ? s.markup : s.markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')));
  }
  return { blob: zip.toBlob(), host };
}

async function siteZipDownload(source = 'current') {
  setStatus('Construyendo ZIP del sitio…', 'busy');
  try {
    const { blob, host } = await buildSiteZip(source);
    const name = `${slug(host)}-sitio-xxcra99r.zip`;
    await download(name, blob);
    setStatus(`ZIP del sitio listo: ${name} (${bytes(blob.size)})`);
  } catch (e) {
    setStatus(`Error al crear el ZIP del sitio: ${e.message || e}`, 'err');
  }
}

const SRC_LABEL = { actual: 'actual', nav: 'menú', header: 'cabecera', footer: 'pie', page: 'enlace', sitemap: 'sitemap' };

function renderSiteProgress() {
  const box = document.getElementById('siteProgress');
  if (!box) return;
  box.innerHTML = siteProgressHtml();
}

function siteProgressHtml() {
  if (!crawl.results.length) return '';
  const ok = crawl.results.filter((r) => r.status === 'ok').length;
  const icon = { pendiente: '○', capturando: '◐', ok: '●', error: '✕', omitida: '–' };
  return `<div class="section"><h3>Recorrido <span class="n">${ok}/${crawl.results.length}</span></h3>
    ${crawl.results
      .map((r) => {
        let p = r.url;
        try {
          p = new URL(r.url).pathname;
        } catch {}
        return `<div class="crawl-row st-${r.status}"><span class="ci">${icon[r.status]}</span><div class="ct"><b>${esc(r.title || p)}</b><span>${esc(r.status === 'ok' ? `${r.stats.files} archivos · ${r.stats.anims} anim.${r.stats.widths ? ` · ${r.stats.widths} anchos` : ''}` : r.msg || r.status)}</span></div>${r.status === 'ok' ? `<button class="btn sm" data-act="site-view" data-url="${esc(r.url)}">Ver</button>` : ''}</div>`;
      })
      .join('')}
    ${!crawl.running && ok ? `<button class="btn primary" data-act="site-zip" style="width:100%;margin-top:8px">Descargar sitio (.zip)</button>` : ''}</div>`;
}

function renderSite() {
  const intro = `<div class="card" style="padding:10px;margin-bottom:12px"><div class="meta">Busca las páginas del sitio en su <b>sitemap.xml</b> y en los enlaces del menú, la cabecera y el pie. Marca las que quieras y XXCRA99R las recorre una a una en una pestaña nueva: carga, hace scroll grabando las animaciones y captura todo. Al final tienes un ZIP del sitio con el código compartido sin duplicar.</div>
    <button class="btn ${crawl.pages ? '' : 'primary'}" data-act="site-discover" style="width:100%;margin-top:8px" ${crawl.discovering || crawl.running ? 'disabled' : ''}>${crawl.discovering ? 'Buscando páginas…' : crawl.pages ? 'Volver a buscar páginas' : 'Buscar páginas del sitio'}</button></div>`;
  if (!crawl.pages) return intro + siteProgressHtml();
  const q = crawl.filter.toLowerCase();
  const visible = crawl.pages.filter((p) => !q || p.url.toLowerCase().includes(q) || (p.label || '').toLowerCase().includes(q));
  const sections = new Map();
  const secCount = new Map();
  for (const p of visible) secCount.set(p.section, (secCount.get(p.section) || 0) + 1);
  const keyOf = (p) => (p.sources.includes('actual') || p.main ? '★ Principales' : secCount.get(p.section) > 2 ? p.section : 'Otras páginas');
  for (const p of visible) {
    const key = keyOf(p);
    (sections.get(key) || sections.set(key, []).get(key)).push(p);
  }
  const keys = [...sections.keys()].sort((a, b) => (a.startsWith('★') ? -1 : b.startsWith('★') ? 1 : a === 'Otras páginas' ? 1 : b === 'Otras páginas' ? -1 : sections.get(b).length - sections.get(a).length));
  const nSel = crawl.pages.filter((p) => crawl.checked.has(p.url) && !p.unsafe).length;
  const list = keys
    .map((k) => {
      const items = sections.get(k);
      const safe = items.filter((p) => !p.unsafe);
      const all = safe.length > 0 && safe.every((p) => crawl.checked.has(p.url));
      const limit = crawl.expanded.has(k) ? items.length : 12;
      return `<div class="site-sec"><label class="site-sec-h"><input type="checkbox" data-act="site-sec" data-sec="${esc(k)}" ${all ? 'checked' : ''} ${crawl.running || !safe.length ? 'disabled' : ''}><b>${esc(k)}</b><span>${items.length}</span></label>
      ${items
        .slice(0, limit)
        .map((p) => `<label class="site-item${p.unsafe ? ' unsafe' : ''}" title="${esc(p.url)}"><input type="checkbox" data-act="site-check" data-url="${esc(p.url)}" ${crawl.checked.has(p.url) && !p.unsafe ? 'checked' : ''} ${p.unsafe || crawl.running ? 'disabled' : ''}>
          <span class="si-t"><b>${esc(p.label || p.path || '/')}</b><i>${esc(p.path)}${p.unsafe ? ' · omitida por seguridad (cierre de sesión, borrado, carrito…)' : ''}</i></span>
          <span class="si-src">${p.sources.map((x) => `<em>${SRC_LABEL[x] || x}</em>`).join('')}</span></label>`)
        .join('')}
      ${items.length > limit ? `<button class="btn sm more" data-act="site-more" data-sec="${esc(k)}">Ver las ${items.length} de ${esc(k)}</button>` : ''}</div>`;
    })
    .join('');
  const o = { ...SITE_DEFAULTS, ...crawl.optsSaved };
  const est = Math.max(1, Math.round((nSel * (20 + (o.record ? 12 : 0) + (o.record && o.hover ? 25 : 0) + (o.responsive ? 20 : 0))) / 60));
  return `${intro}
  <div class="row" style="margin-bottom:8px;align-items:center"><span class="meta"><b>${crawl.pages.length}</b> páginas · <b>${nSel}</b> marcadas</span>
    <span style="margin-left:auto" class="row"><button class="btn sm" data-act="site-sel" data-val="main" ${crawl.running ? 'disabled' : ''}>Principales</button><button class="btn sm" data-act="site-sel" data-val="all" ${crawl.running ? 'disabled' : ''}>Todas</button><button class="btn sm" data-act="site-sel" data-val="none" ${crawl.running ? 'disabled' : ''}>Ninguna</button></span></div>
  <input class="search" id="siteFilter" placeholder="Filtrar páginas…" value="${esc(crawl.filter)}">
  <div class="site-list" data-keep-scroll="site-list">${list || '<div class="meta">Ninguna página coincide.</div>'}</div>
  <div class="card" style="padding:10px;margin:12px 0">
    <label class="opt"><input type="checkbox" id="siteDbg" ${o.debuggerMode ? 'checked' : ''}> <span><b>Captura máxima</b> (DevTools: scripts dinámicos, eval, iframes)</span></label>
    <label class="opt"><input type="checkbox" id="siteDeep" ${o.deep ? 'checked' : ''}> <span><b>Modo profundo</b> durante el recorrido (shaders, GSAP, el.animate desde el inicio). Se desactiva al terminar.</span></label>
    <label class="opt"><input type="checkbox" id="siteRec" ${o.record ? 'checked' : ''}> <span><b>Grabar animaciones</b> mientras hace scroll despacio</span></label>
    <label class="opt"><input type="checkbox" id="siteHover" ${o.hover ? 'checked' : ''} ${o.record ? '' : 'disabled'}> <span><b>Pasar el ratón</b> por botones, enlaces y tarjetas mientras graba (hover). Sin hacer clic.</span></label>
    <label class="opt"><input type="checkbox" id="siteResp" ${o.responsive ? 'checked' : ''}> <span><b>Responsive</b> en cada página, con los tamaños activos de la pestaña Responsive (más lento)</span></label>
    ${crawl.running
      ? `<button class="btn" data-act="site-stop" style="width:100%;margin-top:6px">${crawl.cancel ? 'Deteniendo tras esta página…' : 'Detener'}</button>`
      : `<button class="btn primary" data-act="site-run" style="width:100%;margin-top:6px" ${nSel ? '' : 'disabled'}>Recorrer ${nSel} página${nSel === 1 ? '' : 's'} · ~${est} min</button>`}
    <div class="meta" style="margin-top:6px">Se abre una pestaña nueva que se cierra al terminar. Usa tu sesión de Chrome, así que entra en las páginas como tú; los enlaces que podrían cerrar sesión, borrar o comprar se omiten.</div>
  </div>
  <div id="siteProgress">${siteProgressHtml()}</div>`;
}

// ------------------------------------------------------------------ comparar: a copy (e.g. a clone on localhost) against the original
const cmp = { orig: '', copy: '', paths: '', running: false, cancel: false, steps: [], run: null, images: null, urls: {}, sel: null, list: null, confirm: null };
chrome.storage.local.get('compareForm').then(({ compareForm: f }) => {
  if (f) Object.assign(cmp, { orig: f.orig || '', copy: f.copy || '', paths: f.paths || '' });
  if (currentTab === 'compare') renderAll();
});
const saveCmpForm = () => chrome.storage.local.set({ compareForm: { orig: cmp.orig, copy: cmp.copy, paths: cmp.paths } });
const isHttp = (u) => /^https?:\/\/[^/]/i.test(u || '');
const cmpOrig = () => cmp.orig.trim() || (isHttp(S.url) ? S.url : '');
// one path per line (a full URL works too: only its path is kept)
const cmpPaths = () =>
  [...new Set(cmp.paths.split(/[\n,]+/).map((p) => p.trim()).filter(Boolean).map((p) => {
    try {
      const u = new URL(p, 'http://x');
      return u.pathname + u.search;
    } catch {
      return null;
    }
  }).filter(Boolean))];
const cmpMinutes = (n) => Math.max(1, Math.round((n * 16) / 60));
function cmpBtnLabel() {
  const w = activeWidths().length;
  const p = cmpPaths().length || 1;
  return w ? `Comparar ${p} página${p === 1 ? '' : 's'} × ${w} tamaño${w === 1 ? '' : 's'} · ~${cmpMinutes(p * w)} min` : 'Activa al menos un tamaño en Responsive';
}
function updateCmpBtn() {
  const btn = view.querySelector('[data-act="cmp-run"]');
  if (!btn) return;
  btn.textContent = cmpBtnLabel();
  btn.disabled = !activeWidths().length;
}

async function loadCompares() {
  try {
    cmp.list = await listCompares();
    if (!cmp.run && !cmp.running && cmp.list.length) {
      const saved = await getCompare(cmp.list[0].id);
      if (saved) showRun(saved.run, saved.images);
    }
  } catch (e) {
    cmp.list = [];
    console.warn('compares', e);
  }
  if (currentTab === 'compare') renderAll();
}

function showRun(run, images) {
  Object.values(cmp.urls).forEach((u) => URL.revokeObjectURL(u));
  cmp.run = run;
  cmp.images = images;
  cmp.urls = Object.fromEntries(Object.entries(images).map(([name, blob]) => [name, URL.createObjectURL(blob)]));
  const first = run.results.find((r) => !r.error);
  cmp.sel = first ? `${first.slug}-${first.width}` : null;
}

async function compareRun() {
  const orig = cmpOrig();
  const copyUrl = cmp.copy.trim();
  if (!isHttp(orig)) return setStatus('Pon la dirección del original (https://…).', 'err');
  if (!isHttp(copyUrl)) return setStatus('Pon la dirección de la copia (p. ej. http://localhost:3000).', 'err');
  const widths = activeWidths();
  if (!widths.length) return setStatus('Activa al menos un tamaño en la pestaña Responsive.', 'err');
  let jobs;
  try {
    jobs = planJobs(orig, copyUrl, cmpPaths());
  } catch {
    return setStatus('Alguna dirección no es válida.', 'err');
  }
  cmp.orig = orig;
  saveCmpForm();
  Object.assign(cmp, { running: true, cancel: false, steps: jobs.flatMap((j) => widths.map((w) => ({ key: `${j.slug}-${w}`, path: j.path, width: w, status: 'pendiente' }))) });
  renderAll();
  const origTab = tabId;
  let work = null;
  const t0 = Date.now();
  try {
    const win = await chrome.windows.getCurrent();
    work = await chrome.tabs.create({ url: 'about:blank', active: true, windowId: win.id, ...(origTab != null ? { openerTabId: origTab } : {}) });
    const PHASE = { original: 'Midiendo el original…', copia: 'Midiendo la copia…', comparando: 'Comparando…' };
    const { run, images } = await runCompare({
      tabId: work.id,
      original: orig,
      copy: copyUrl,
      jobs,
      widths,
      navigate: (u) => navigateAndWait(work.id, u),
      cancelled: () => cmp.cancel,
      progress: (i, total, job, width, phase, r) => {
        const st = cmp.steps.find((x) => x.key === `${job.slug}-${width}`);
        if (phase === 'hecho') Object.assign(st, { status: r.error ? 'error' : 'ok', msg: r.error || '', score: r.score });
        else Object.assign(st, { status: 'capturando', msg: PHASE[phase] });
        setStatus(`[${i}/${total}] ${job.path} · ${width}px · ${phase === 'hecho' ? (r.error ? 'error' : pct(r.score)) : PHASE[phase]}`, 'busy');
        renderCmpProgress();
      },
    });
    cmp.steps.forEach((st) => st.status === 'pendiente' && (st.status = 'omitida'));
    if (run.results.some((r) => !r.error)) {
      await saveCompare(run, images);
      showRun(run, images);
      cmp.list = await listCompares();
      setStatus(`Comparación lista · parecido medio ${pct(run.avg)} · ${Math.round((Date.now() - t0) / 1000)} s${run.cancelled ? ' (detenida)' : ''}`);
    } else setStatus(run.cancelled ? 'Comparación detenida.' : `No se pudo comparar: ${run.results[0]?.error || 'error'}`, 'err');
  } catch (e) {
    setStatus(`Error al comparar: ${e.message || e}`, 'err');
  } finally {
    cmp.running = false;
    if (work) await chrome.tabs.remove(work.id).catch(() => {});
    if (origTab != null) await chrome.tabs.update(origTab, { active: true }).catch(() => {});
    renderAll();
  }
}

const cmpIcon = { pendiente: '○', capturando: '◐', ok: '●', error: '✕', omitida: '–' };
function cmpProgressHtml() {
  if (!cmp.running) return '';
  const done = cmp.steps.filter((s) => s.status === 'ok' || s.status === 'error').length;
  return `<div class="section"><h3>Comparando <span class="n">${done}/${cmp.steps.length}</span></h3>${cmp.steps
    .map((s) => `<div class="crawl-row st-${s.status}"><span class="ci">${cmpIcon[s.status]}</span><div class="ct"><b>${esc(s.path)} · ${s.width}px</b><span>${esc(s.status === 'ok' ? pct(s.score) : s.msg || s.status)}</span></div></div>`)
    .join('')}</div>`;
}
function renderCmpProgress() {
  const box = document.getElementById('cmpProgress');
  if (box) box.innerHTML = cmpProgressHtml();
}

const openReport = (anchor = '') => chrome.tabs.create({ url: chrome.runtime.getURL(`sidepanel/report.html?id=${cmp.run.id}${anchor ? `#${anchor}` : ''}`), active: true });

function cmpResultHtml() {
  const run = cmp.run;
  if (!run || cmp.running) return '';
  const widths = [...new Set(run.results.map((r) => r.width))].sort((a, b) => a - b);
  const paths = [...new Set(run.results.map((r) => r.path))];
  const grid = `<table class="cmp-grid"><thead><tr><th>página</th>${widths.map((w) => `<th>${w}</th>`).join('')}</tr></thead><tbody>${paths
    .map(
      (p) =>
        `<tr><td title="${esc(p)}">${esc(p)}</td>${widths
          .map((w) => {
            const r = run.results.find((x) => x.path === p && x.width === w);
            if (!r) return '<td>—</td>';
            const key = `${r.slug}-${w}`;
            return `<td><button data-act="cmp-sel" data-key="${key}" class="${r.error ? 'tone-bad' : `tone-${tone(r.score)}`}${cmp.sel === key ? ' sel' : ''}" title="${esc(r.error || `${r.elements.length} estilos distintos · ${r.missing.length} faltan · ${r.extra.length} sobran`)}">${r.error ? 'error' : pct(r.score)}</button></td>`;
          })
          .join('')}</tr>`
    )
    .join('')}</tbody></table>`;
  const r = run.results.find((x) => `${x.slug}-${x.width}` === cmp.sel);
  let detail = '';
  if (r?.error) detail = `<div class="meta" style="color:var(--x-red)">${esc(r.error)}</div>`;
  else if (r) {
    const items = (arr, n, f) => (arr.length ? `<ul class="cmp-list">${arr.slice(0, n).map(f).join('')}</ul>${arr.length > n ? `<div class="meta" style="margin-top:4px">… y ${arr.length - n} más en el informe completo</div>` : ''}` : '<div class="meta">Nada.</div>');
    detail = `<div class="section"><div class="cmp-detail-h"><b>${esc(r.path)} · ${r.width}px</b><span class="tone-${tone(r.score)}">${pct(r.score)}</span></div>
      <div class="meta">altura ${r.heights.original}px → ${r.heights.copia}px · ${r.sections} secciones · ${r.matched} elementos emparejados${r.ignored ? ' · azul = se mueve solo' : ''}</div>
      <div class="cmp-shot" data-act="cmp-open" data-key="${cmp.sel}" title="Abrir en el informe completo"><img src="${cmp.urls[r.img.diff] || ''}" alt="Diferencias a ${r.width}px"></div>
      <div class="section"><h3>Estilos distintos <span class="n">${r.elements.length}</span></h3>${items(r.elements, 25, (e) => `<li><b>${esc(e.tag)}</b> «${esc(e.text.slice(0, 60))}»<ul>${e.diffs.map((d) => `<li>${esc(d.prop)}: <code>${esc(d.a)}</code> → <code>${esc(d.b)}</code></li>`).join('')}</ul></li>`)}</div>
      <div class="section"><h3>Faltan en la copia <span class="n">${r.missing.length}</span></h3>${items(r.missing, 12, (e) => `<li>${e.kind === 'media' ? 'imagen' : esc(e.tag)} «${esc(e.text.slice(0, 60))}»</li>`)}</div>
      <div class="section"><h3>Sobran en la copia <span class="n">${r.extra.length}</span></h3>${items(r.extra, 12, (e) => `<li>${e.kind === 'media' ? 'imagen' : esc(e.tag)} «${esc(e.text.slice(0, 60))}»</li>`)}</div></div>`;
  }
  return `<div class="card" style="padding:12px;margin-bottom:14px">
    <div class="row" style="align-items:baseline;justify-content:space-between"><span class="cmp-score tone-${tone(run.avg)}">${pct(run.avg)}</span><span class="meta">${esc(new Date(run.date).toLocaleString('es'))}</span></div>
    <div class="meta" style="margin:2px 0 10px">parecido visual medio · <b>${esc(hostOf(run.original))}</b> → <b>${esc(run.copy.replace(/^https?:\/\//, ''))}</b></div>
    ${grid}
    <div class="row" style="margin-top:10px"><button class="btn sm" data-act="cmp-open">Informe completo</button><button class="btn sm" data-act="cmp-md" title="La lista de cambios «original → copia» en Markdown, para corregir a mano o pasársela a un agente">Copiar cambios</button><button class="btn sm" data-act="cmp-zip">Descargar (.zip)</button></div>
  </div>${detail}`;
}

function renderCompare() {
  const orig = cmpOrig();
  const sizes = activeWidths().map((w) => {
    const v = sizeOf(w);
    return `<span class="chip">${v ? sizeIcon(v) : ''}${v ? `${esc(v.name)} ` : ''}<i>${w}</i></span>`;
  });
  const siteN = crawl.pages ? crawl.pages.filter((p) => crawl.checked.has(p.url) && !p.unsafe).length : 0;
  const dis = cmp.running ? 'disabled' : '';
  const form = `<div class="card" style="padding:12px;margin-bottom:14px">
    <div class="meta" style="margin-bottom:10px">Compara una copia (tu clon en local, por ejemplo) con el original. Abre los dos en una pestaña nueva a cada tamaño, hace capturas de página completa y mide cada texto, botón e imagen: te da el % de parecido y la lista de lo que hay que corregir.</div>
    <label class="field"><span>Original <button class="btn sm" data-act="cmp-here" ${dis} title="Usar la dirección de la pestaña actual">Esta pestaña</button></span><input id="cmpOrig" type="url" placeholder="https://sitio-original.com" value="${esc(orig)}" ${dis}></label>
    <label class="field"><span>Copia</span><input id="cmpCopy" type="url" placeholder="http://localhost:3000" value="${esc(cmp.copy)}" ${dis}><i>Con varias páginas es la base: se le añade la ruta de cada una.</i></label>
    <label class="field"><span>Páginas ${siteN ? `<button class="btn sm" data-act="cmp-site" ${dis}>Usar las ${siteN} marcadas en Sitio</button>` : ''}</span><textarea id="cmpPaths" rows="3" placeholder="/\n/about" ${dis}>${esc(cmp.paths)}</textarea><i>Una ruta por línea. Vacío: solo la página del original.</i></label>
    <div class="field"><span>Tamaños <button class="btn sm" data-act="cmp-sizes">Cambiar en Responsive</button></span><div class="chips cmp-sizes">${sizes.join('') || '<span class="meta">Ninguno activo.</span>'}</div></div>
    ${cmp.running
      ? `<button class="btn" data-act="cmp-stop" style="width:100%">${cmp.cancel ? 'Deteniendo…' : 'Detener'}</button>`
      : `<button class="btn primary" data-act="cmp-run" style="width:100%" ${activeWidths().length ? '' : 'disabled'}>${cmpBtnLabel()}</button>`}
    <div class="meta" style="margin-top:6px">La pestaña nueva se cierra al terminar. Chrome muestra un aviso de depuración mientras dura.</div>
  </div>`;
  const list = cmp.list?.length
    ? `<div class="section"><h3>Comparaciones guardadas <span class="n">${cmp.list.length}</span></h3>${cmp.list
        .map(
          (c) => `<div class="card hist-row"><div class="hist-top"><span class="hist-ico tone-${tone(c.avg)}">●</span><div class="hist-t"><b>${esc(hostOf(c.original))} → ${esc(c.copy.replace(/^https?:\/\//, ''))}</b><span>${pct(c.avg)} · ${c.pages.length} pág. × ${c.widths.length} tamaños · ${esc(new Date(c.date).toLocaleString('es'))}</span></div>
          <button class="btn sm" data-act="cmp-load" data-cid="${c.id}" ${cmp.run?.id === c.id ? 'disabled' : ''}>${cmp.run?.id === c.id ? 'Abierta' : 'Abrir'}</button><button class="btn sm${cmp.confirm === c.id ? ' danger' : ''}" data-act="cmp-del" data-cid="${c.id}">${cmp.confirm === c.id ? '¿Borrar?' : '✕'}</button></div></div>`
        )
        .join('')}</div>`
    : '';
  return `${form}<div id="cmpProgress">${cmpProgressHtml()}</div>${cmpResultHtml()}${list}`;
}

// ------------------------------------------------------------------ events
view.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const holder = el.closest('[data-id]');
  const it = holder ? reg.get(holder.dataset.id) : null;
  switch (act) {
    case 'toggle': {
      if (e.target.closest('.item-tools')) return;
      const item = el.closest('.item');
      item.classList.toggle('open');
      const pre = item.querySelector('pre.code');
      if (pre && !pre.dataset.filled && it?.code) {
        pre.innerHTML = highlight(it.code, it.lang);
        pre.dataset.filled = '1';
      }
      break;
    }
    case 'copy':
      if (it?.code) copy(it.code);
      break;
    case 'copytext':
      copy(el.dataset.text);
      break;
    case 'hl':
    case 'replay':
      try {
        await inject('content/collector.js');
        const n = await page(act === 'hl' ? 'highlight' : 'replay', it.selector);
        toast(n ? `${act === 'hl' ? 'Resaltados' : 'Reiniciados'} ${n} elementos` : 'No se encontró en la página');
      } catch {
        toast('No se pudo');
      }
      break;
    case 'dlitem':
      if (it?.download?.text) download(`animations/${it.download.name}`, it.download.text, 'application/json');
      else if (it?.download?.url) dlUrl(it.download.url);
      break;
    case 'dlasset':
      if (it?.url) dlUrl(it.url);
      break;
    case 'svg':
      if (e.shiftKey) download(`svg/${it.name}`, it.text, 'image/svg+xml');
      else copy(it.text);
      break;
    case 'more': {
      const lst = reg.get(el.dataset.listId);
      const wrap = el.parentElement;
      const next = lst.items.slice(lst.shown, lst.shown + 40);
      lst.shown += next.length;
      el.insertAdjacentHTML('beforebegin', next.map((i) => itemHtml(i)).join(''));
      if (lst.shown >= lst.items.length) el.remove();
      else el.textContent = `Mostrar más (${lst.items.length - lst.shown})`;
      void wrap;
      break;
    }
    case 'sub':
      sub[el.dataset.sub] = el.dataset.val;
      renderAll();
      break;
    case 'open':
      openViewer(it.file || it);
      break;
    case 'zip':
      zipDownload();
      break;
    case 'zip-anim':
      zipDownload('anim');
      break;
    case 'zip-code':
      zipDownload('code');
      break;
    case 'zip-assets':
      zipDownload('assets');
      break;
    case 'clone':
      download('clone.html', buildClone(), 'text/html');
      break;
    case 'clone-live':
      download('clone-con-scripts.html', buildClone({ keepScripts: true, reveal: false }), 'text/html');
      break;
    case 'designmd':
      download('DESIGN.md', exportDesignMd(S.data, S.ds, S.anim), 'text/markdown');
      break;
    case 'report':
      download('report.json', JSON.stringify({ ...S.data, html: undefined }, null, 2), 'application/json');
      break;
    case 'copy-all-kf':
      copy((S.anim.sections.find((s) => s.id === 'keyframes')?.items || []).map((i) => i.code).join('\n\n'));
      break;
    case 'token': {
      const f = tokensFiles().find(([p]) => p === el.dataset.path);
      if (e.shiftKey) copy(f[1]);
      else download(f[0], f[1]);
      break;
    }
    case 'inspect':
      toggleInspector();
      break;
    case 'pk-component':
      copy(it.component);
      break;
    case 'pk-html':
      copy(it.html);
      break;
    case 'pk-css':
      copy(it.css);
      break;
    case 'pk-dl':
      download(`components/${slug(it.label)}.html`, it.component, 'text/html');
      break;
    case 'pk-preview': {
      const url = URL.createObjectURL(new Blob([it.component], { type: 'text/html' }));
      chrome.tabs.create({ url, active: true });
      break;
    }
    case 'pk-hl':
      try {
        await inject('content/collector.js');
        await page('highlight', it.selector);
      } catch {}
      break;
    case 'pk-del':
      S.picks = S.picks.filter((p) => p !== it);
      persist();
      renderAll();
      break;
    case 'resp-run':
      runResponsive();
      break;
    case 'resp-add': {
      const c = respSizes.find((v) => v.id === 'custom');
      c.w = parseWidths(`${c.w},${el.dataset.px}`).join(', ');
      c.on = true;
      saveSizes();
      renderAll();
      break;
    }
    case 'resp-shot':
      if (it?.url) chrome.tabs.create({ url: it.url, active: true });
      break;
    case 'resp-zip':
      zipDownload('responsive');
      break;
    case 'leave-history':
      leaveHistoryView();
      setStatus('');
      renderAll();
      break;
    case 'h-open':
      openSaved(el.dataset.hid);
      break;
    case 'h-zip':
      await openSaved(el.dataset.hid);
      zipDownload();
      break;
    case 'h-pages':
      hist.open.has(el.dataset.hid) ? hist.open.delete(el.dataset.hid) : hist.open.add(el.dataset.hid);
      renderAll();
      break;
    case 'h-sitezip':
      siteZipDownload(el.dataset.hid);
      break;
    case 'h-del':
      if (hist.confirm !== el.dataset.hid) {
        hist.confirm = el.dataset.hid;
        renderAll();
        break;
      }
      hist.confirm = null;
      await deleteEntry(el.dataset.hid);
      if (S.fromHistory?.id === el.dataset.hid) leaveHistoryView();
      toast('Captura borrada');
      loadHistory();
      break;
    case 'h-clear':
      if (hist.confirm !== 'all') {
        hist.confirm = 'all';
        renderAll();
        break;
      }
      hist.confirm = null;
      await clearAll();
      leaveHistoryView();
      toast('Historial borrado');
      loadHistory();
      break;
    case 'site-discover':
      siteDiscover();
      break;
    case 'site-check':
      el.checked ? crawl.checked.add(el.dataset.url) : crawl.checked.delete(el.dataset.url);
      renderAll();
      break;
    case 'site-sec': {
      const q = crawl.filter.toLowerCase();
      const k = el.dataset.sec;
      const vis = crawl.pages.filter((p) => !q || p.url.toLowerCase().includes(q) || (p.label || '').toLowerCase().includes(q));
      const cnt = new Map();
      vis.forEach((p) => cnt.set(p.section, (cnt.get(p.section) || 0) + 1));
      const keyOf = (p) => (p.sources.includes('actual') || p.main ? '★ Principales' : cnt.get(p.section) > 2 ? p.section : 'Otras páginas');
      vis.filter((p) => !p.unsafe && keyOf(p) === k).forEach((p) => (el.checked ? crawl.checked.add(p.url) : crawl.checked.delete(p.url)));
      renderAll();
      break;
    }
    case 'site-sel':
      crawl.checked = new Set(crawl.pages.filter((p) => !p.unsafe && (el.dataset.val === 'all' || (el.dataset.val === 'main' && p.main))).map((p) => p.url));
      renderAll();
      break;
    case 'site-more':
      crawl.expanded.add(el.dataset.sec);
      renderAll();
      break;
    case 'site-run':
      siteRun();
      break;
    case 'site-stop':
      crawl.cancel = true;
      renderAll();
      break;
    case 'site-zip':
      siteZipDownload('current');
      break;
    case 'cmp-run':
      compareRun();
      break;
    case 'cmp-stop':
      cmp.cancel = true;
      renderAll();
      break;
    case 'cmp-here':
      if (isHttp(S.url)) cmp.orig = S.url;
      saveCmpForm();
      renderAll();
      break;
    case 'cmp-site':
      cmp.paths = crawl.pages
        .filter((p) => crawl.checked.has(p.url) && !p.unsafe)
        .map((p) => new URL(p.url).pathname + new URL(p.url).search)
        .join('\n');
      if (crawl.origin) cmp.orig = crawl.origin + '/';
      saveCmpForm();
      renderAll();
      break;
    case 'cmp-sizes':
      currentTab = 'responsive';
      renderAll();
      break;
    case 'cmp-sel':
      cmp.sel = el.dataset.key;
      renderAll();
      break;
    case 'cmp-open':
      if (cmp.run) openReport(el.dataset.key || '');
      break;
    case 'cmp-md':
      if (cmp.run) copy(diffMarkdown(cmp.run));
      break;
    case 'cmp-zip':
      if (cmp.run) {
        setStatus('Construyendo ZIP…', 'busy');
        const blob = await compareZip(cmp.run, cmp.images);
        const host = slug(hostOf(cmp.run.original));
        await download(`comparacion-${host}-${cmp.run.date.slice(0, 16).replace(/[^\d]/g, '')}.zip`, blob, 'application/zip', host);
        setStatus(`ZIP listo (${bytes(blob.size)})`);
      }
      break;
    case 'cmp-load': {
      const saved = await getCompare(el.dataset.cid);
      if (saved) showRun(saved.run, saved.images);
      renderAll();
      break;
    }
    case 'cmp-del':
      if (cmp.confirm !== el.dataset.cid) {
        cmp.confirm = el.dataset.cid;
        renderAll();
        break;
      }
      cmp.confirm = null;
      await deleteCompare(el.dataset.cid);
      if (cmp.run?.id === el.dataset.cid) {
        Object.values(cmp.urls).forEach((u) => URL.revokeObjectURL(u));
        Object.assign(cmp, { run: null, images: null, urls: {}, sel: null });
      }
      toast('Comparación borrada');
      loadCompares();
      break;
    case 'site-view': {
      const i = crawl.results.findIndex((r) => r.url === el.dataset.url);
      const r = crawl.results[i];
      if (r?.historyId) openSaved(r.historyId);
      else if (crawl.sessions[i]) {
        if (!S.fromHistory) liveS = S;
        S = { ...crawl.sessions[i], fromHistory: { id: null, capturedAt: crawl.sessions[i].data.meta.capturedAt } };
        currentTab = 'summary';
        renderAll();
      }
      break;
    }
  }
});

view.addEventListener('change', (e) => {
  if (e.target.dataset.size) {
    const v = respSizes.find((x) => x.id === e.target.dataset.size);
    v.on = e.target.checked;
    e.target.closest('.rs-row').classList.toggle('off', !v.on);
    saveSizes();
    updateRespBtn();
    return;
  }
  if (e.target.dataset.sizeW) {
    const v = respSizes.find((x) => x.id === e.target.dataset.sizeW);
    const list = parseWidths(v.w);
    v.w = v.id === 'custom' ? list.join(', ') : String(list[0] || RESP_SIZES.find((d) => d.id === v.id).w);
    e.target.value = v.w;
    if (v.id === 'custom' && !list.length && v.on) {
      v.on = false;
      $('#rsw-custom').checked = false;
      e.target.closest('.rs-row').classList.add('off');
    }
    saveSizes();
    updateRespBtn();
    return;
  }
  if (['siteDbg', 'siteDeep', 'siteRec', 'siteHover', 'siteResp'].includes(e.target.id)) {
    crawl.optsSaved = siteOptsFromUi();
    chrome.storage.local.set({ siteOpts: crawl.optsSaved });
    $('#siteHover').disabled = !crawl.optsSaved.record;
    const o = crawl.optsSaved;
    const btn = view.querySelector('[data-act="site-run"]');
    const n = crawl.checked?.size || 0;
    if (btn && n) btn.textContent = `Recorrer ${n} página${n === 1 ? '' : 's'} · ~${Math.max(1, Math.round((n * (20 + (o.record ? 12 : 0) + (o.record && o.hover ? 25 : 0) + (o.responsive ? 20 : 0))) / 60))} min`;
  }
});
chrome.storage.local.get('siteOpts').then(({ siteOpts }) => siteOpts && (crawl.optsSaved = siteOpts));
view.addEventListener('keydown', (e) => {
  if (e.target.id !== 'codeSearch') return;
  if (e.key === 'Enter' && e.target.value.trim().length >= 2) {
    const res = searchCode(e.target.value.trim());
    $('#searchResults').innerHTML = `<div class="section"><h3>Resultados en el código <span class="n">${res.length}</span></h3>${res.slice(0, 200).map((r) => `<div class="file" data-act="open" data-id="${R(r)}"><span class="badge">${esc(r.file.kind)}</span><span class="name" style="direction:ltr">${esc(r.subtitle)}</span></div>`).join('') || '<div class="meta">Sin resultados.</div>'}</div>`;
  }
});
view.addEventListener('input', (e) => {
  if (e.target.id === 'siteFilter') {
    crawl.filter = e.target.value;
    const pos = e.target.selectionStart;
    renderAll();
    const f = document.getElementById('siteFilter');
    f.focus();
    f.setSelectionRange(pos, pos);
    return;
  }
  if (e.target.dataset.sizeW) {
    const v = respSizes.find((x) => x.id === e.target.dataset.sizeW);
    v.w = e.target.value;
    if (v.id === 'custom' && !v.on && parseWidths(v.w).length) {
      v.on = true;
      $('#rsw-custom').checked = true;
      e.target.closest('.rs-row').classList.remove('off');
    }
    saveSizes();
    updateRespBtn();
    return;
  }
  if (['cmpOrig', 'cmpCopy', 'cmpPaths'].includes(e.target.id)) {
    cmp[{ cmpOrig: 'orig', cmpCopy: 'copy', cmpPaths: 'paths' }[e.target.id]] = e.target.value;
    saveCmpForm();
    updateCmpBtn();
    return;
  }
  if (e.target.id !== 'codeSearch') return;
  sub.codeQuery = e.target.value;
  const list = reg.get(e.target.dataset.listId);
  $('#fileList').innerHTML = fileListHtml(list, sub.codeQuery);
});

async function dlUrl(url) {
  try {
    if (url.startsWith('data:')) {
      const res = await fetch(url);
      return download(`assets/${slug('data')}-${Date.now()}`, await res.blob());
    }
    const { buf, contentType } = await fetchBinary(url, 200_000_000);
    download(`assets/${urlToPath(url, { contentType }).split('/').pop()}`, new Blob([buf], { type: contentType }));
  } catch (err) {
    chrome.downloads.download({ url }).catch(() => toast(`No se pudo descargar: ${err.message || err}`));
  }
}

async function zipDownload(only = null) {
  if (!S.data) return;
  const btn = $('#btnZip');
  btn.disabled = true;
  setStatus('Construyendo ZIP…', 'busy');
  try {
    const blob = await buildZip({ only, withAssets: only === 'assets' ? true : opts.assets });
    const name = `${slug(S.data.meta.host)}${only ? '-' + only : ''}-xxcra99r.zip`;
    await download(name, blob);
    setStatus(`ZIP listo: ${name} (${bytes(blob.size)})`);
  } catch (e) {
    setStatus(`Error al crear el ZIP: ${e.message || e}`, 'err');
  } finally {
    btn.disabled = false;
  }
}

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  currentTab = b.dataset.tab;
  if (currentTab === 'history') loadHistory();
  if (currentTab === 'compare') loadCompares();
  renderAll();
  window.scrollTo(0, 0);
});
$('#btnCapture').addEventListener('click', capture);
$('#btnRecord').addEventListener('click', toggleRecord);
$('#btnInspect').addEventListener('click', () => toggleInspector());
$('#btnZip').addEventListener('click', () => zipDownload());
$('#optDeep').addEventListener('change', (e) => setDeep(e.target.checked));
for (const id of ['optDebugger', 'optSourceMaps', 'optAssets', 'optHistory'])
  $('#' + id).addEventListener('change', () => chrome.storage.local.set({ [id]: $('#' + id).checked }));
chrome.storage.local.get(['optDebugger', 'optSourceMaps', 'optAssets', 'optHistory']).then((o) => {
  for (const [k, v] of Object.entries(o)) if (typeof v === 'boolean') $('#' + k).checked = v;
});

// keep the tabs bar under the sticky header
new ResizeObserver(() => document.documentElement.style.setProperty('--header-h', $('.top').offsetHeight + 'px')).observe($('.top'));

// ------------------------------------------------------------------ tab tracking
// ?tab=<id> pins the panel to one tab (used when the panel is opened as a normal page, e.g. for tests)
const pinnedTab = Number(new URLSearchParams(location.search).get('tab')) || null;

async function attachToActiveTab() {
  if (pinnedTab) return switchTo(await chrome.tabs.get(pinnedTab));
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  switchTo(tab);
}
function switchTo(tab) {
  if (tabId !== null) cache.set(tabId, S.fromHistory ? liveS || newSession(S.url) : S);
  liveS = null;
  tabId = tab.id;
  S = cache.get(tabId) || newSession(tab.url);
  S.url = tab.url || S.url;
  inspecting = false;
  $('#btnInspect').classList.remove('on');
  clearInterval(recTimer);
  $('#btnRecord').classList.remove('rec');
  $('#btnRecord').textContent = 'Grabar';
  setStatus(isRestricted(S.url) ? 'Chrome no permite capturar esta página.' : '');
  refreshDeep();
  renderAll();
}
chrome.tabs.onActivated.addListener(async ({ tabId: id }) => {
  if (pinnedTab || crawl.running || cmp.running) return;
  const tab = await chrome.tabs.get(id);
  const win = await chrome.windows.getCurrent();
  if (tab.windowId === win.id) switchTo(tab);
});
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (id !== tabId) return;
  const T = S.fromHistory ? liveS : S;
  if (!T) return;
  if (info.url && info.url !== T.url) {
    const sameDoc = T.url && info.url.split('#')[0] === T.url.split('#')[0];
    T.url = info.url;
    if (!sameDoc && T.data) T.stale = true;
    refreshDeep();
    renderAll();
  } else if (info.status === 'loading' && T.data) {
    T.stale = true;
    inspecting = false;
    $('#btnInspect').classList.remove('on');
    renderAll();
  }
  void tab;
});

attachToActiveTab();
if (pinnedTab) window.__xcr = { buildZip, buildClone, buildSiteZip, listEntries, getSession, get S() { return S; }, get crawl() { return crawl; }, get cmp() { return cmp; } };
