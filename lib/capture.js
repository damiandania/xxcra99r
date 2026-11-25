// Code capture: fetches every stylesheet / script / JSON the page uses (bypassing CORS through the
// extension's host permissions), optionally asks Chrome's DevTools protocol for the exact code the
// browser parsed (incl. dynamic and eval'd scripts, constructed stylesheets), and rebuilds original
// source files from source maps.
import { absolutizeCss, fetchWithTimeout, pool, sleep, urlToPath } from './util.js';

const isJsUrl = (u) => /\.(m?js|cjs|jsx|ts)(\?|#|$)/i.test(u);
const isCssUrl = (u) => /\.css(\?|#|$)/i.test(u);
const isJsonUrl = (u) => /\.json(\?|#|$)/i.test(u) || /\/(lottie|animation)s?\//i.test(u);

export async function captureCode(tabId, data, opts = {}, progress = () => {}) {
  const files = new Map(); // key: url or synthetic id -> file
  const errors = [];
  const add = (key, file) => {
    const prev = files.get(key);
    if (prev && prev.from === 'debugger' && file.from !== 'debugger') return;
    files.set(key, { size: file.text?.length || 0, ...file });
  };

  // ---- HTML
  add('html:rendered', { path: 'html/rendered.html', kind: 'html', url: data.meta.url, text: data.html.rendered, from: 'dom', label: 'HTML renderizado (DOM tras JS)' });
  try {
    progress('Descargando HTML original…');
    const r = await fetchWithTimeout(data.meta.url);
    add('html:original', { path: 'html/original.html', kind: 'html', url: data.meta.url, text: r.body, from: 'fetch', label: 'HTML original (servidor)' });
  } catch (e) {
    errors.push({ url: data.meta.url, error: String(e.message || e) });
  }

  // ---- CSS
  progress('Descargando hojas de estilo…');
  const cssJobs = [];
  let inlineCss = 0;
  let constructed = 0;
  for (const s of data.stylesheets) {
    if (s.href) cssJobs.push(s);
    else if (s.kind === 'style') {
      const text = s.rawText || s.text || '';
      if (text.trim()) add(`css:inline:${s.index}`, { path: `css/inline/style-${++inlineCss}.css`, kind: 'css', url: data.meta.url, text, from: 'inline', label: `<style> #${inlineCss}${s.owner ? ' · ' + s.owner : ''}` });
    } else if (s.text?.trim()) {
      add(`css:constructed:${s.index}`, { path: `css/constructed/${s.kind}-${++constructed}.css`, kind: 'css', url: data.meta.url, text: s.text, from: 'cssom', label: `${s.kind}${s.owner ? ' · ' + s.owner : ''}` });
    }
  }
  const seenCss = new Set();
  const fetchCss = async (href, fallbackText, depth = 0) => {
    if (seenCss.has(href) || depth > 4) return;
    seenCss.add(href);
    let text = null;
    let from = 'fetch';
    let sourceMapHeader = null;
    try {
      const r = await fetchWithTimeout(href);
      text = r.body;
      sourceMapHeader = r.sourceMapHeader;
    } catch (e) {
      if (fallbackText) {
        text = fallbackText;
        from = 'cssom';
      } else errors.push({ url: href, error: String(e.message || e) });
    }
    if (text == null) return;
    text = absolutizeCss(text, href);
    add(href, { path: `css/${urlToPath(href, { fallbackExt: '.css' })}`, kind: 'css', url: href, text, from, sourceMapHeader });
    const imports = [...text.matchAll(/@import\s+(?:url\()?\s*['"]?([^'")\s;]+)/g)].map((m) => m[1]);
    for (const u of imports) await fetchCss(u, null, depth + 1);
  };
  await pool(cssJobs, 6, (s) => fetchCss(s.href, s.text));

  // ---- JS
  progress('Descargando scripts…');
  let inlineJs = 0;
  for (const s of data.scripts) {
    if (!s.src && s.text?.trim()) {
      const isData = s.type && !/javascript|module|ecmascript|^$/.test(s.type);
      if (isData) continue;
      add(`js:inline:${inlineJs}`, { path: `js/inline/script-${++inlineJs}.js`, kind: 'js', url: data.meta.url, text: s.text, from: 'inline', label: `<script> inline #${inlineJs}${s.id ? ' #' + s.id : ''}${s.module ? ' (module)' : ''}` });
    }
  }
  const jsUrls = new Set();
  data.scripts.forEach((s) => s.src && jsUrls.add(s.src));
  data.preloads.forEach((u) => isJsUrl(u) && jsUrls.add(u));
  data.resources.forEach((r) => (r.initiator === 'script' || isJsUrl(r.url)) && !r.url.startsWith('chrome-extension:') && jsUrls.add(r.url));
  // CSS discovered only through performance entries (dynamic imports, CSS-in-JS chunk files)
  const extraCss = data.resources.filter((r) => isCssUrl(r.url) && !seenCss.has(r.url)).map((r) => r.url);
  await pool(extraCss, 6, (u) => fetchCss(u, null));
  await pool([...jsUrls], 6, async (u) => {
    try {
      const r = await fetchWithTimeout(u);
      add(u, { path: `js/${urlToPath(u, { fallbackExt: '.js' })}`, kind: 'js', url: u, text: r.body, from: 'fetch', sourceMapHeader: r.sourceMapHeader });
    } catch (e) {
      errors.push({ url: u, error: String(e.message || e) });
    }
  });

  // ---- JSON (lottie, data)
  progress('Buscando JSON y Lottie…');
  const jsonUrls = new Set(data.resources.filter((r) => isJsonUrl(r.url) || ((r.initiator === 'fetch' || r.initiator === 'xmlhttprequest') && !/\.(png|jpe?g|webp|gif|svg|woff2?|mp4|webm)(\?|$)/i.test(r.url))).map((r) => r.url));
  (data.animations.libraryData.lottie || []).forEach((l) => l.path && !l.animationData && jsonUrls.add(l.path));
  const lotties = [];
  await pool([...jsonUrls].slice(0, 150), 6, async (u) => {
    try {
      const r = await fetchWithTimeout(u, { timeout: 15000 });
      if (r.size > 8_000_000) return;
      const text = r.body.trim();
      if (!/^[[{]/.test(text)) return;
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        return;
      }
      if (json && json.layers && json.v && (json.fr || json.ip != null)) {
        lotties.push({ name: u.split('/').pop().split('?')[0] || 'lottie.json', url: u, animationData: json });
      } else if (r.size < 3_000_000) {
        add(u, { path: `data/${urlToPath(u, { fallbackExt: '.json' })}`, kind: 'json', url: u, text, from: 'fetch' });
      }
    } catch {}
  });

  // ---- DevTools protocol (max capture)
  if (opts.debuggerMode) {
    progress('Conectando con DevTools protocol…');
    try {
      const dbg = await debuggerCapture(tabId, progress);
      const known = new Map([...files.values()].map((f) => [f.text, f]));
      for (const f of dbg) {
        const same = known.get(f.text);
        if (same) {
          // identical code already captured: just mark it as confirmed by DevTools
          same.confirmed = true;
          continue;
        }
        add(f.key, f);
        known.set(f.text, f);
      }
    } catch (e) {
      errors.push({ url: 'chrome.debugger', error: String(e.message || e) });
    }
  }

  // ---- Source maps
  let sources = [];
  if (opts.sourceMaps !== false) {
    progress('Reconstruyendo fuentes originales (source maps)…');
    sources = await extractSourceMaps([...files.values()], progress, errors);
  }

  return { files: [...files.values()], sources, lotties, errors };
}

// ------------------------------------------------------------------ chrome.debugger capture
async function debuggerCapture(tabId, progress) {
  const target = { tabId };
  const send = (method, params = {}) => chrome.debugger.sendCommand(target, method, params);
  const scripts = new Map();
  const sheets = new Map();
  const onEvent = (src, method, params) => {
    if (src.tabId !== tabId) return;
    if (method === 'Debugger.scriptParsed') scripts.set(params.scriptId, params);
    else if (method === 'CSS.styleSheetAdded') sheets.set(params.header.styleSheetId, params.header);
  };
  await chrome.debugger.attach(target, '1.3');
  chrome.debugger.onEvent.addListener(onEvent);
  const out = [];
  try {
    await send('Page.enable');
    await send('DOM.enable');
    await send('CSS.enable');
    await send('Debugger.enable', { maxScriptsCacheSize: 200e6 });
    await sleep(1200);

    // Every resource Chrome has for each frame (incl. iframes)
    const tree = await send('Page.getResourceTree');
    const resources = [];
    const walk = (ft) => {
      for (const r of ft.resources || []) resources.push({ frameId: ft.frame.id, ...r });
      resources.push({ frameId: ft.frame.id, url: ft.frame.url, type: 'Document', mimeType: 'text/html' });
      for (const c of ft.childFrames || []) walk(c);
    };
    walk(tree.frameTree);
    const textTypes = new Set(['Document', 'Stylesheet', 'Script', 'XHR', 'Fetch', 'Manifest', 'Other']);
    progress(`DevTools: ${resources.length} recursos, ${scripts.size} scripts, ${sheets.size} hojas…`);
    await pool(
      resources.filter((r) => textTypes.has(r.type) && !r.url.startsWith('data:') && !r.url.startsWith('chrome-extension:')),
      6,
      async (r) => {
        try {
          const { content, base64Encoded } = await send('Page.getResourceContent', { frameId: r.frameId, url: r.url });
          if (base64Encoded) return;
          const kind = r.type === 'Stylesheet' ? 'css' : r.type === 'Script' ? 'js' : r.type === 'Document' ? 'html' : 'json';
          if (kind === 'json' && !/^\s*[[{]/.test(content)) return;
          const dir = kind === 'json' ? 'data' : kind;
          out.push({
            key: r.type === 'Document' ? `frame:${r.url}` : r.url,
            path: `${dir === 'html' ? 'html/frames' : dir}/${urlToPath(r.url, { fallbackExt: '.' + (kind === 'json' ? 'json' : kind) })}`,
            kind,
            url: r.url,
            text: kind === 'css' ? absolutizeCss(content, r.url) : content,
            from: 'debugger',
          });
        } catch {}
      }
    );

    // Every parsed script (inline, dynamic, eval, workers in page)
    let evalN = 0;
    await pool([...scripts.values()], 6, async (s) => {
      if (s.url?.startsWith('chrome-extension:') || s.url?.startsWith('chrome:')) return;
      if (s.executionContextAuxData && s.executionContextAuxData.isDefault === false) return; // isolated worlds (extensions)
      try {
        const { scriptSource } = await send('Debugger.getScriptSource', { scriptId: s.scriptId });
        if (!scriptSource?.trim() || /window\.__scraper\b|__xcraprInspector|__scraperHooks/.test(scriptSource.slice(0, 400))) return;
        const isInline = s.url && (s.startLine > 0 || s.startColumn > 0 || s.embedderName === s.url && /\.html?|\/$/.test(s.url));
        let key, path, label;
        if (!s.url) {
          key = `eval:${s.hash}`;
          path = `js/eval/vm-${++evalN}.js`;
          label = `eval / new Function #${evalN}`;
        } else if (isInline) {
          key = `inline:${s.url}:${s.startLine}`;
          path = `js/inline-devtools/${urlToPath(s.url, { fallbackExt: '' }).replace(/\.[a-z]+$/i, '')}-L${s.startLine + 1}.js`;
          label = `inline L${s.startLine + 1}`;
        } else {
          key = s.url;
          path = `js/${urlToPath(s.url, { fallbackExt: '.js' })}`;
        }
        out.push({ key, path, kind: 'js', url: s.url || null, text: scriptSource, from: 'debugger', label, sourceMapURL: s.sourceMapURL || null, isModule: s.isModule });
      } catch {}
    });

    // Every stylesheet, incl. constructed and CSS-in-JS
    let cN = 0;
    await pool([...sheets.values()], 6, async (h) => {
      if (h.origin === 'user-agent' || h.origin === 'injected' || h.sourceURL?.startsWith('chrome-extension:')) return;
      try {
        const { text } = await send('CSS.getStyleSheetText', { styleSheetId: h.styleSheetId });
        if (!text?.trim()) return;
        const constructed = h.isConstructed || !h.sourceURL;
        const key = h.isInline || constructed ? `cssdbg:${h.styleSheetId}` : h.sourceURL;
        const path = h.isInline || constructed ? `css/devtools/${constructed ? 'constructed' : 'inline'}-${++cN}.css` : `css/${urlToPath(h.sourceURL, { fallbackExt: '.css' })}`;
        out.push({ key, path, kind: 'css', url: h.sourceURL || null, text: h.sourceURL ? absolutizeCss(text, h.sourceURL) : text, from: 'debugger', label: constructed ? `constructed sheet #${cN}` : h.isInline ? `inline <style> #${cN}` : undefined, sourceMapURL: h.sourceMapURL || null });
      } catch {}
    });
  } finally {
    chrome.debugger.onEvent.removeListener(onEvent);
    try {
      await chrome.debugger.detach(target);
    } catch {}
  }
  return out;
}

// ------------------------------------------------------------------ source maps
function cleanSourcePath(src, sourceRoot) {
  let p = (sourceRoot ? sourceRoot.replace(/\/?$/, '/') : '') + src;
  p = p.replace(/^[a-z-]+:\/\/+/i, '').replace(/^\/+/, '').replace(/\?.*$/, '');
  const parts = [];
  for (const seg of p.split('/')) {
    if (seg === '..') {
      parts.pop();
      continue;
    }
    if (seg === '.' || !seg) continue;
    parts.push(seg.replace(/[<>:"\\|?*\x00-\x1f]/g, '_').slice(0, 100));
  }
  return parts.join('/') || 'unknown';
}

async function extractSourceMaps(files, progress, errors) {
  const jobs = [];
  for (const f of files) {
    if (!(f.kind === 'js' || f.kind === 'css') || !f.text) continue;
    let ref = f.sourceMapURL || f.sourceMapHeader || null;
    if (!ref) {
      const tail = f.text.slice(-4000);
      const m = [...tail.matchAll(/[#@]\s*sourceMappingURL\s*=\s*([^\s'"*]+)/g)].pop();
      if (m) ref = m[1];
    }
    if (!ref) continue;
    jobs.push({ file: f, ref });
  }
  const seenMaps = new Set();
  const out = new Map();
  let done = 0;
  await pool(jobs.slice(0, 400), 6, async ({ file, ref }) => {
    let mapText;
    let mapUrl = ref;
    try {
      if (ref.startsWith('data:')) {
        const comma = ref.indexOf(',');
        const meta = ref.slice(0, comma);
        const payload = ref.slice(comma + 1);
        mapText = meta.includes('base64') ? new TextDecoder().decode(Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))) : decodeURIComponent(payload);
        mapUrl = `${file.url || 'inline'}#inline-map`;
      } else {
        mapUrl = new URL(ref, file.url || location.href).href;
        if (seenMaps.has(mapUrl)) return;
        seenMaps.add(mapUrl);
        mapText = (await fetchWithTimeout(mapUrl, { timeout: 20000 })).body;
      }
      const map = JSON.parse(mapText.replace(/^\)\]\}'[^\n]*\n/, ''));
      const sections = map.sections ? map.sections.map((s) => s.map) : [map];
      for (const m of sections) {
        (m.sources || []).forEach((src, i) => {
          const content = m.sourcesContent?.[i];
          if (typeof content !== 'string' || !content.trim()) return;
          const path = cleanSourcePath(src, m.sourceRoot);
          if (!out.has(path)) out.set(path, { path, text: content, size: content.length, map: mapUrl, bundle: file.url, nodeModules: /node_modules\//.test(path) });
        });
      }
      file.sourceMap = mapUrl;
    } catch (e) {
      if (!ref.startsWith('data:')) errors.push({ url: mapUrl, error: `source map: ${e.message || e}` });
    }
    done++;
    if (done % 10 === 0) progress(`Source maps ${done}/${jobs.length}…`);
  });
  return [...out.values()];
}

// ------------------------------------------------------------------ binary assets
export async function fetchBinary(url, maxBytes = 30_000_000) {
  if (url.startsWith('data:')) {
    const res = await fetch(url);
    return { buf: await res.arrayBuffer(), contentType: res.headers.get('content-type') || '' };
  }
  const r = await fetchWithTimeout(url, { as: 'buffer', timeout: 30000 });
  if (r.size > maxBytes) throw new Error('too large');
  return { buf: r.body, contentType: r.contentType };
}
