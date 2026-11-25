// Element inspector — isolated-world content script, injected on demand.
// Hover to measure (margin / padding / content), click to capture an element as a standalone
// component: HTML + every matching CSS rule (incl. :hover/:focus states and media queries),
// the @keyframes / @font-face / CSS variables it needs, and its live animations.
(() => {
  if (window.__xcraprInspector) return;
  const I = (window.__xcraprInspector = { active: false, extraSheets: [] });

  // ---------------------------------------------------------------- overlay (Shadow DOM isolated)
  let host, root, boxes, label, current;
  const ensureOverlay = () => {
    if (host?.isConnected) return;
    host = document.createElement('xcrapr-overlay');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        .b{position:fixed;pointer-events:none;box-sizing:border-box}
        .m{background:rgba(255,155,60,.28)}
        .p{background:rgba(90,200,120,.30)}
        .c{background:rgba(70,140,255,.32);outline:1px solid rgba(70,140,255,.9)}
        .l{position:fixed;font:600 11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;background:#0b0b0c;color:#f5f5f5;
           padding:5px 7px;border-radius:6px;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.35);max-width:90vw;overflow:hidden;text-overflow:ellipsis}
        .l b{color:#c6ff3d;font-weight:700}
        .l i{color:#9aa0a6;font-style:normal}
        .hint{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);font:600 12px/1 system-ui,sans-serif;background:#0b0b0c;color:#fff;
           padding:9px 14px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.35)}
        .hint kbd{font:inherit;background:#26262a;border-radius:4px;padding:2px 5px;margin:0 2px}
        .flash{position:fixed;pointer-events:none;border:2px solid #c6ff3d;border-radius:4px;animation:f .6s ease-out forwards}
        @keyframes f{from{opacity:1}to{opacity:0;transform:scale(1.03)}}
      </style>
      <div class="b m"></div><div class="b p"></div><div class="b c"></div><div class="l"></div>
      <div class="hint">XXCRA99R · clic para capturar · <kbd>↑</kbd> padre · <kbd>Esc</kbd> salir</div>`;
    const [m, p, c] = root.querySelectorAll('.b');
    boxes = { m, p, c };
    label = root.querySelector('.l');
    document.documentElement.appendChild(host);
  };

  const place = (div, x, y, w, h) => {
    div.style.left = x + 'px';
    div.style.top = y + 'px';
    div.style.width = Math.max(0, w) + 'px';
    div.style.height = Math.max(0, h) + 'px';
  };

  const shortSel = (el) => {
    let s = el.localName;
    if (el.id) s += '#' + el.id;
    const cls = [...el.classList].slice(0, 3);
    if (cls.length) s += '.' + cls.join('.');
    return s;
  };

  const draw = (el) => {
    if (!el || !boxes) return;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const n = (v) => parseFloat(v) || 0;
    const mt = n(cs.marginTop), mr = n(cs.marginRight), mb = n(cs.marginBottom), ml = n(cs.marginLeft);
    const bt = n(cs.borderTopWidth), br = n(cs.borderRightWidth), bb = n(cs.borderBottomWidth), bl = n(cs.borderLeftWidth);
    const pt = n(cs.paddingTop), pr = n(cs.paddingRight), pb = n(cs.paddingBottom), pl = n(cs.paddingLeft);
    place(boxes.m, r.left - ml, r.top - mt, r.width + ml + mr, r.height + mt + mb);
    place(boxes.p, r.left + bl, r.top + bt, r.width - bl - br, r.height - bt - bb);
    place(boxes.c, r.left + bl + pl, r.top + bt + pt, r.width - bl - br - pl - pr, r.height - bt - bb - pt - pb);
    const fam = cs.fontFamily.split(',')[0].replace(/["']/g, '');
    label.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = shortSel(el);
    const i = document.createElement('i');
    i.textContent = ` ${Math.round(r.width)}×${Math.round(r.height)} · ${fam} ${cs.fontSize}/${cs.fontWeight}`;
    label.append(b, i);
    const ly = r.top > 34 ? r.top - 30 : r.bottom + 8;
    label.style.left = Math.max(4, Math.min(r.left, innerWidth - 320)) + 'px';
    label.style.top = Math.max(4, Math.min(ly, innerHeight - 28)) + 'px';
  };

  const deepTarget = (e) => {
    const path = e.composedPath?.() || [];
    for (const n of path) if (n.nodeType === 1 && n !== host) return n;
    return e.target;
  };

  const onMove = (e) => {
    const t = deepTarget(e);
    if (!t || t === host) return;
    current = t;
    draw(current);
  };
  const onScroll = () => current && draw(current);
  const block = (e) => {
    if (!I.active) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  const onClick = (e) => {
    block(e);
    const el = current || deepTarget(e);
    if (!el) return;
    flash(el);
    try {
      const data = capture(el);
      chrome.runtime.sendMessage({ type: 'scraper:picked', data });
    } catch (err) {
      chrome.runtime.sendMessage({ type: 'scraper:picked-error', error: String(err) });
    }
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      stop();
      chrome.runtime.sendMessage({ type: 'scraper:inspector-state', active: false });
    } else if (e.key === 'ArrowUp' && current?.parentElement) {
      e.preventDefault();
      current = current.parentElement || current.getRootNode()?.host || current;
      draw(current);
    }
  };

  const flash = (el) => {
    const r = el.getBoundingClientRect();
    const f = document.createElement('div');
    f.className = 'flash';
    place(f, r.left - 2, r.top - 2, r.width + 4, r.height + 4);
    root.appendChild(f);
    setTimeout(() => f.remove(), 700);
  };

  const start = () => {
    if (I.active) return;
    I.active = true;
    ensureOverlay();
    host.style.display = '';
    addEventListener('mousemove', onMove, true);
    addEventListener('click', onClick, true);
    addEventListener('mousedown', block, true);
    addEventListener('mouseup', block, true);
    addEventListener('pointerdown', block, true);
    addEventListener('keydown', onKey, true);
    addEventListener('scroll', onScroll, true);
  };
  const stop = () => {
    I.active = false;
    if (host) host.style.display = 'none';
    removeEventListener('mousemove', onMove, true);
    removeEventListener('click', onClick, true);
    removeEventListener('mousedown', block, true);
    removeEventListener('mouseup', block, true);
    removeEventListener('pointerdown', block, true);
    removeEventListener('keydown', onKey, true);
    removeEventListener('scroll', onScroll, true);
  };

  // ---------------------------------------------------------------- capture
  const STATE_RE = /:(hover|focus-visible|focus-within|focus|active|visited|target|checked|disabled|enabled|placeholder-shown|open)\b(\([^)]*\))?/g;
  const PSEUDO_EL_RE = /::?(before|after|placeholder|marker|selection|first-line|first-letter|backdrop|file-selector-button|cue|part\([^)]*\)|slotted\([^)]*\)|-webkit-[\w-]+|-moz-[\w-]+)/g;

  const splitSelectors = (s) => {
    const out = [];
    let depth = 0, cur = '';
    for (const ch of s) {
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      if (ch === ',' && depth === 0) {
        out.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };

  const effSelector = (rule) => {
    const own = rule.selectorText || '';
    const parent = rule.parentRule;
    if (parent instanceof CSSStyleRule) {
      const ps = effSelector(parent);
      return splitSelectors(own)
        .map((s) => (s.includes('&') ? s.replace(/&/g, `:is(${ps})`) : `:is(${ps}) ${s}`))
        .join(', ');
    }
    return own;
  };

  const ruleMatches = (rule, nodes) => {
    const sels = splitSelectors(effSelector(rule));
    let state = false;
    for (const s of sels) {
      const stripped = s.replace(PSEUDO_EL_RE, '').replace(STATE_RE, '').trim() || '*';
      let test = stripped.replace(/:is\(\s*\)/g, '*').replace(/:not\(\s*\)/g, '').replace(/>\s*$/, '');
      try {
        if (nodes.some((n) => n.matches(test))) {
          return { match: true, state: /:(hover|focus|active|focus-visible|focus-within)/.test(s) };
        }
      } catch {}
    }
    return { match: false, state };
  };

  const ctxText = (r) => {
    if (r instanceof CSSMediaRule) return `@media ${r.conditionText || r.media.mediaText}`;
    if (window.CSSSupportsRule && r instanceof CSSSupportsRule) return `@supports ${r.conditionText}`;
    if (window.CSSContainerRule && r instanceof CSSContainerRule) return `@container ${r.containerName || ''} ${r.containerQuery || r.conditionText}`.replace(/\s+/g, ' ');
    if (window.CSSLayerBlockRule && r instanceof CSSLayerBlockRule) return `@layer ${r.name}`;
    if (window.CSSScopeRule && r instanceof CSSScopeRule) return `@scope (${r.start || ''})${r.end ? ` to (${r.end})` : ''}`;
    if (window.CSSStartingStyleRule && r instanceof CSSStartingStyleRule) return '@starting-style';
    return null;
  };
  const wrap = (css, ctx) => ctx.reduceRight((acc, c) => `${c} {\n  ${acc.replace(/\n/g, '\n  ')}\n}`, css);

  const readable = (sheet) => {
    try {
      return sheet.cssRules;
    } catch {
      return null;
    }
  };

  const sheetsFor = (el) => {
    const list = [];
    const root = el.getRootNode();
    const add = (s, src) => list.push({ sheet: s, src });
    for (const s of document.styleSheets) {
      if (readable(s)) add(s, s.href || 'inline <style>');
      else {
        const extra = I.extraSheets.find((x) => x.href === s.href);
        if (extra) add(extra.sheet, s.href);
      }
    }
    for (const s of document.adoptedStyleSheets || []) add(s, 'adopted');
    if (root instanceof ShadowRoot) {
      for (const s of root.styleSheets) add(s, 'shadow');
      for (const s of root.adoptedStyleSheets || []) add(s, 'shadow-adopted');
    }
    return list;
  };

  const n2 = (v) => Math.round(parseFloat(v) * 100) / 100;
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const cv = document.createElement('canvas');
  cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const hex = (c) => {
    if (!c || c === 'transparent') return null;
    cx.clearRect(0, 0, 1, 1);
    cx.fillStyle = '#000';
    cx.fillStyle = c;
    cx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = cx.getImageData(0, 0, 1, 1).data;
    if (!a) return null;
    return '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('') + (a < 255 ? a.toString(16).padStart(2, '0') : '');
  };
  const bgOf = (el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const h = hex(getComputedStyle(cur).backgroundColor);
      if (h && h.length === 7) return h;
      cur = cur.parentElement || cur.getRootNode()?.host;
    }
    return '#ffffff';
  };

  const fullSel = (el) => {
    const parts = [];
    let cur = el;
    if (el === document.body || el === document.documentElement) return el.localName;
    for (let i = 0; cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && i < 5; i++) {
      let p = cur.localName;
      if (cur.id) {
        parts.unshift(p + '#' + CSS.escape(cur.id));
        break;
      }
      const cls = [...cur.classList].slice(0, 2);
      if (cls.length) p += '.' + cls.map((c) => CSS.escape(c)).join('.');
      const par = cur.parentElement;
      if (par) {
        const same = [...par.children].filter((c) => c.localName === cur.localName);
        if (same.length > 1) p += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(p);
      cur = par;
    }
    return parts.join(' > ');
  };

  function capture(el) {
    const nodes = [el, ...el.querySelectorAll('*')].slice(0, 800);
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();

    // matched rules
    const rules = [];
    const animNames = new Set();
    const usedVars = new Set();
    const keyframesAll = new Map();
    const fontFacesAll = [];
    const walk = (list, ctx, src, depth = 0) => {
      if (!list || depth > 10) return;
      for (const r of list) {
        try {
          if (r instanceof CSSKeyframesRule) {
            keyframesAll.set(r.name, wrap(r.cssText, ctx.filter((c) => c.startsWith('@media') || c.startsWith('@supports'))));
          } else if (r instanceof CSSFontFaceRule) {
            fontFacesAll.push(r);
          } else if (r instanceof CSSStyleRule) {
            const m = ruleMatches(r, nodes);
            let nestedMatch = false;
            if (!m.match && r.cssRules?.length) {
              const anyNested = (rs) => [...rs].some((x) => (x instanceof CSSStyleRule && ruleMatches(x, nodes).match) || (x.cssRules && anyNested(x.cssRules)));
              nestedMatch = anyNested(r.cssRules);
            }
            if (m.match || nestedMatch) {
              rules.push({ css: wrap(r.cssText, ctx), state: m.state || /:(hover|focus|active)/.test(r.cssText.split('{')[0]), src, ctx: ctx.join(' ') });
              const an = r.style.getPropertyValue('animation-name') || '';
              an.split(',').forEach((x) => x.trim() && x.trim() !== 'none' && animNames.add(x.trim()));
              const sh = r.style.getPropertyValue('animation');
              if (sh) sh.split(',').forEach((part) => part.trim().split(/\s+/).forEach((tok) => animNames.add(tok)));
              for (const v of r.cssText.matchAll(/var\(\s*(--[\w-]+)/g)) usedVars.add(v[1]);
            }
          } else if (r instanceof CSSImportRule) {
            walk(readable(r.styleSheet), ctx, r.href, depth + 1);
          } else if (r.cssRules) {
            const c = ctxText(r);
            walk(r.cssRules, c ? [...ctx, c] : ctx, src, depth + 1);
          }
        } catch {}
      }
    };
    for (const { sheet, src } of sheetsFor(el)) walk(readable(sheet), [], src);

    // computed animation names in subtree
    for (const n of nodes) {
      const a = getComputedStyle(n).animationName;
      if (a && a !== 'none') a.split(',').forEach((x) => animNames.add(x.trim()));
      for (const v of (n.getAttribute('style') || '').matchAll(/var\(\s*(--[\w-]+)/g)) usedVars.add(v[1]);
    }
    const keyframes = [...animNames].filter((n) => keyframesAll.has(n)).map((n) => keyframesAll.get(n));

    // css variables (resolved at the element)
    const vars = {};
    const resolveVar = (name, depth = 0) => {
      if (vars[name] != null || depth > 8) return;
      const v = cs.getPropertyValue(name).trim() || getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      vars[name] = v;
      for (const m of v.matchAll(/var\(\s*(--[\w-]+)/g)) resolveVar(m[1], depth + 1);
    };
    usedVars.forEach((v) => resolveVar(v));

    // fonts used
    const families = new Set();
    nodes.forEach((n) => getComputedStyle(n).fontFamily.split(',').forEach((f) => families.add(f.replace(/["']/g, '').trim().toLowerCase())));
    const fontFaces = fontFacesAll.filter((r) => families.has(r.style.getPropertyValue('font-family').replace(/["']/g, '').trim().toLowerCase())).map((r) => r.cssText);

    // animations (live) in subtree
    const animations = [];
    try {
      for (const a of el.getAnimations({ subtree: true }).slice(0, 100)) {
        let kf = null, timing = null;
        try {
          kf = a.effect.getKeyframes().map(({ computedOffset, ...k }) => k);
          const t = a.effect.getTiming();
          timing = { duration: t.duration, delay: t.delay, iterations: String(t.iterations), direction: t.direction, easing: t.easing, fill: t.fill };
        } catch {}
        animations.push({ type: a.constructor.name, name: a.animationName || a.transitionProperty || a.id || '', target: fullSel(a.effect?.target), keyframes: kf, timing, playState: a.playState });
      }
    } catch {}

    // inherited context for a standalone component
    const parent = el.parentElement || el.getRootNode()?.host || document.body;
    const pcs = getComputedStyle(parent);
    const inherited = {
      'font-family': pcs.fontFamily,
      'font-size': pcs.fontSize,
      'font-weight': pcs.fontWeight,
      'line-height': pcs.lineHeight,
      'letter-spacing': pcs.letterSpacing,
      color: pcs.color,
      'background-color': bgOf(parent),
      '-webkit-font-smoothing': pcs.webkitFontSmoothing || 'auto',
    };

    let html;
    try {
      const shadowRoots = nodes.map((n) => n.shadowRoot).filter(Boolean);
      html = shadowRoots.length && el.getHTML ? `<${el.localName}${[...el.attributes].map((a) => ` ${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join('')}>${el.getHTML({ serializableShadowRoots: true, shadowRoots })}</${el.localName}>` : el.outerHTML;
    } catch {
      html = el.outerHTML;
    }
    if (html.length > 800000) html = html.slice(0, 800000) + '<!-- truncated -->';

    const css = [
      Object.keys(vars).length ? `:root {\n${Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}` : '',
      fontFaces.join('\n'),
      keyframes.join('\n\n'),
      rules.map((r) => r.css).join('\n\n'),
    ]
      .filter(Boolean)
      .join('\n\n');

    const fg = hex(cs.color);
    const bg = bgOf(el);
    const ratio = fg && fg.length === 7 ? (() => {
      const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100;
    })() : null;

    const component = `<!DOCTYPE html>
<html lang="${document.documentElement.lang || 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="${location.href}">
<title>${shortSel(el)} — XXCRA99R</title>
<style>
/* Captured from ${location.href} by XXCRA99R */
html, body { margin: 0; }
body { min-height: 100vh; display: grid; place-items: center; padding: 32px; box-sizing: border-box;
${Object.entries(inherited).map(([k, v]) => `  ${k}: ${v};`).join('\n')}
}
.xcrapr-root { width: ${Math.round(rect.width)}px; max-width: 100%; }

${css}
</style>
</head>
<body>
<div class="xcrapr-root">
${html}
</div>
</body>
</html>`;

    return {
      selector: fullSel(el),
      tag: el.localName,
      label: shortSel(el),
      url: location.href,
      text: (el.innerText || '').trim().slice(0, 400),
      box: {
        width: n2(rect.width),
        height: n2(rect.height),
        margin: [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft],
        padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft],
        border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
      },
      typography: {
        'font-family': cs.fontFamily,
        'font-size': cs.fontSize,
        'font-weight': cs.fontWeight,
        'line-height': cs.lineHeight,
        'letter-spacing': cs.letterSpacing,
        'text-transform': cs.textTransform,
        'text-align': cs.textAlign,
        color: cs.color,
      },
      layout: {
        display: cs.display,
        position: cs.position,
        'flex-direction': cs.flexDirection,
        'justify-content': cs.justifyContent,
        'align-items': cs.alignItems,
        gap: cs.gap,
        'grid-template-columns': cs.gridTemplateColumns,
        overflow: cs.overflow,
        'z-index': cs.zIndex,
      },
      visual: {
        background: cs.backgroundColor,
        'background-image': cs.backgroundImage,
        border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
        'border-radius': cs.borderRadius,
        'box-shadow': cs.boxShadow,
        opacity: cs.opacity,
        transform: cs.transform,
        filter: cs.filter,
        'backdrop-filter': cs.backdropFilter,
        transition: cs.transition,
        animation: cs.animation,
      },
      colors: { fg, bg, ratio, aa: ratio != null ? ratio >= 4.5 : null, aaLarge: ratio != null ? ratio >= 3 : null },
      rules: rules.slice(0, 600),
      stateRules: rules.filter((r) => r.state).map((r) => r.css),
      keyframes,
      fontFaces,
      vars,
      animations,
      html,
      css,
      component,
    };
  }

  // ---------------------------------------------------------------- messages
  chrome.runtime.onMessage.addListener((msg, _s, send) => {
    if (msg?.type === 'scraper:inspector-toggle') {
      I.active ? stop() : start();
      chrome.runtime.sendMessage({ type: 'scraper:inspector-state', active: I.active });
      send({ active: I.active });
    } else if (msg?.type === 'scraper:inspector-set') {
      msg.active ? start() : stop();
      send({ active: I.active });
    } else if (msg?.type === 'scraper:css-texts') {
      I.extraSheets = [];
      for (const { href, text } of msg.sheets || []) {
        try {
          const s = new CSSStyleSheet();
          s.replaceSync(text.replace(/@import[^;]+;/g, ''));
          I.extraSheets.push({ href, sheet: s });
        } catch {}
      }
      send({ ok: I.extraSheets.length });
    } else if (msg?.type === 'scraper:inspector-ping') {
      send({ active: I.active });
    }
  });
})();
