// Page collector — injected on demand into the page's MAIN world so it can read library globals
// (gsap, lottie, Webflow…). Exposes window.__scraper.{collect, recStart, recStop, recStatus}.
(() => {
  if (window.__scraper?.version >= 5) return;

  const HOOKS = () => window.__scraperHooks || null;

  // ---------------------------------------------------------------- helpers
  const sel = (el) => {
    try {
      if (!el || el.nodeType !== 1) return null;
      const root = el.getRootNode();
      if (el.id && root.querySelectorAll?.('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
      const parts = [];
      let cur = el;
      if (el === document.body || el === document.documentElement) return el.localName;
      for (let i = 0; cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && i < 5; i++) {
        let p = cur.localName;
        if (cur.id) {
          parts.unshift(p + '#' + CSS.escape(cur.id));
          break;
        }
        const cls = [...cur.classList]
          .filter((c) => c.length < 40 && !/^(is-|has-|active$|open$|show$|visible$|aos-animate$|in-view)/.test(c))
          .slice(0, 2);
        if (cls.length) p += '.' + cls.map((c) => CSS.escape(c)).join('.');
        const parent = cur.parentElement;
        if (parent) {
          const same = [...parent.children].filter((c) => c.localName === cur.localName);
          if (same.length > 1) p += `:nth-of-type(${same.indexOf(cur) + 1})`;
        }
        parts.unshift(p);
        cur = parent;
      }
      let s = parts.join(' > ');
      if (root instanceof ShadowRoot) s = `${sel(root.host)} ⟶ ${s}`;
      return s;
    } catch {
      return null;
    }
  };

  const fnSrc = (fn) => {
    try {
      return Function.prototype.toString.call(fn).slice(0, 4000);
    } catch {
      return '[function]';
    }
  };

  const safe = (v, depth = 4, seen = new WeakSet()) => {
    if (v == null) return v;
    const t = typeof v;
    if (t === 'number') return Number.isFinite(v) ? v : String(v);
    if (t === 'string') return v.length > 50000 ? v.slice(0, 50000) + '…' : v;
    if (t === 'boolean') return v;
    if (t === 'function') return { __fn: fnSrc(v) };
    if (t !== 'object') return String(v);
    try {
      if (v.nodeType === 1) return { __el: sel(v) };
      if (v.nodeType) return { __node: v.nodeName };
      if (v === window) return { __win: true };
    } catch {
      return '[Unreadable]';
    }
    if (depth <= 0) return Array.isArray(v) ? `[Array(${v.length})]` : '[Object]';
    if (seen.has(v)) return '[Circular]';
    seen.add(v);
    if (Array.isArray(v) || v instanceof NodeList || v instanceof HTMLCollection)
      return Array.from(v).slice(0, 300).map((x) => safe(x, depth - 1, seen));
    if (ArrayBuffer.isView(v)) return `[${v.constructor.name}(${v.length})]`;
    if (v instanceof Map) return safe(Object.fromEntries([...v].slice(0, 200)), depth, seen);
    if (v instanceof Set) return safe([...v], depth, seen);
    const o = {};
    let n = 0;
    for (const k of Object.keys(v)) {
      if (k.startsWith('_') || n++ > 200) continue;
      try {
        o[k] = safe(v[k], depth - 1, seen);
      } catch {
        o[k] = '[Unreadable]';
      }
    }
    return o;
  };

  // Every element, including open shadow roots (and closed ones recorded by deep-mode hooks).
  const allElements = () => {
    const out = [];
    const roots = [];
    const hooks = HOOKS();
    const walk = (root) => {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let n = w.nextNode();
      while (n) {
        out.push(n);
        const sr = n.shadowRoot || hooks?.closedRoots?.get?.(n);
        if (sr) {
          roots.push(sr);
          walk(sr);
        }
        n = w.nextNode();
      }
    };
    walk(document);
    return { elements: out, shadowRoots: roots };
  };

  const allSheets = (shadowRoots) => {
    const out = [];
    const add = (sheet, kind, owner) => {
      if (!sheet || out.some((s) => s.sheet === sheet)) return;
      out.push({ sheet, kind, owner });
    };
    for (const s of document.styleSheets) add(s, s.href ? 'link' : 'style', s.ownerNode);
    for (const s of document.adoptedStyleSheets || []) add(s, 'adopted', null);
    for (const r of shadowRoots) {
      for (const s of r.styleSheets) add(s, 'shadow', r.host);
      for (const s of r.adoptedStyleSheets || []) add(s, 'shadow-adopted', r.host);
    }
    return out;
  };

  const readRules = (sheet) => {
    try {
      return sheet.cssRules;
    } catch {
      return null;
    }
  };

  const condText = (r) => {
    if (r instanceof CSSMediaRule) return `@media ${r.conditionText || r.media.mediaText}`;
    if (window.CSSSupportsRule && r instanceof CSSSupportsRule) return `@supports ${r.conditionText}`;
    if (window.CSSContainerRule && r instanceof CSSContainerRule) return `@container ${r.containerName || ''} ${r.containerQuery || r.conditionText}`.replace(/\s+/g, ' ');
    if (window.CSSLayerBlockRule && r instanceof CSSLayerBlockRule) return `@layer ${r.name}`;
    if (window.CSSScopeRule && r instanceof CSSScopeRule) return `@scope (${r.start || ''})${r.end ? ` to (${r.end})` : ''}`;
    if (window.CSSStartingStyleRule && r instanceof CSSStartingStyleRule) return '@starting-style';
    if (r instanceof CSSStyleRule) return r.selectorText;
    return r.cssText.split('{')[0].trim();
  };

  const walkRules = (rules, cb, ctx = [], depth = 0) => {
    if (!rules || depth > 12) return;
    for (const r of rules) {
      try {
        cb(r, ctx);
        if (r instanceof CSSImportRule) {
          walkRules(readRules(r.styleSheet), cb, [...ctx, `@import ${r.href}`], depth + 1);
        } else if (r.cssRules && !(r instanceof CSSKeyframesRule)) {
          walkRules(r.cssRules, cb, [...ctx, condText(r)], depth + 1);
        }
      } catch {}
    }
  };

  const wrapCtx = (cssText, ctx) => {
    let out = cssText;
    for (let i = ctx.length - 1; i >= 0; i--) {
      if (ctx[i].startsWith('@import')) continue;
      out = `${ctx[i]} {\n  ${out.replace(/\n/g, '\n  ')}\n}`;
    }
    return out;
  };

  // Any CSS color -> {hex, rgba}
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = colorCanvas.height = 1;
  const cctx = colorCanvas.getContext('2d', { willReadFrequently: true });
  const colorCache = new Map();
  const toHex = (c) => {
    if (!c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)') return null;
    if (colorCache.has(c)) return colorCache.get(c);
    let res = null;
    try {
      cctx.clearRect(0, 0, 1, 1);
      cctx.fillStyle = '#000';
      cctx.fillStyle = c;
      cctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = cctx.getImageData(0, 0, 1, 1).data;
      if (a === 0) res = null;
      else {
        const h = (n) => n.toString(16).padStart(2, '0');
        res = '#' + h(r) + h(g) + h(b) + (a < 255 ? h(a) : '');
      }
    } catch {}
    colorCache.set(c, res);
    return res;
  };

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'HEAD', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'BR', 'WBR']);
  const urlRe = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
  const abs = (u, base = location.href) => {
    try {
      return new URL(u, base).href;
    } catch {
      return u;
    }
  };

  const inc = (map, key, extra, weight = 1) => {
    if (key == null || key === '') return;
    const e = map.get(key) || { count: 0 };
    e.count += weight;
    if (extra) for (const [k, v] of Object.entries(extra)) (e[k] ||= new Set()).add(v);
    map.set(key, e);
  };
  const mapToList = (map, limit = 200) =>
    [...map]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, limit)
      .map(([value, e]) => {
        const o = { value, count: e.count };
        for (const [k, v] of Object.entries(e)) if (v instanceof Set) o[k] = [...v].slice(0, 20);
        return o;
      });

  // ---------------------------------------------------------------- library detection
  const LIBS = [
    ['GSAP', () => window.gsap?.version || (window.gsapVersions && window.gsapVersions.join(', ')) || window.TweenMax?.version, 'animation'],
    ['GSAP ScrollTrigger', () => window.ScrollTrigger?.version || (window.ScrollTrigger && '?'), 'animation'],
    ['anime.js', () => window.anime?.version || (window.anime && '?'), 'animation'],
    ['Lottie', () => (window.lottie || window.bodymovin) && ((window.lottie || window.bodymovin).version || '?') || (document.querySelector('lottie-player,dotlottie-player,dotlottie-wc') && 'web component'), 'animation'],
    ['Motion / Motion One', () => window.Motion && (window.Motion.version || '?'), 'animation'],
    ['Framer Motion (Framer)', () => (document.querySelector('[data-framer-appear-id],[data-framer-name],script[type="framer/appear"]') && 'Framer site'), 'animation'],
    ['Velocity.js', () => (window.Velocity || window.jQuery?.Velocity) && '?', 'animation'],
    ['Popmotion', () => window.popmotion && '?', 'animation'],
    ['Theatre.js', () => (window.__TheatreJS_StudioBundle || window.Theatre) && '?', 'animation'],
    ['AOS', () => window.AOS ? '?' : document.querySelector('[data-aos]') && 'data-aos', 'scroll'],
    ['ScrollReveal', () => (window.ScrollReveal || window.sr?.store) && '?', 'scroll'],
    ['WOW.js / Animate.css', () => (window.WOW && 'WOW') || (document.querySelector('[class*="animate__"]') && 'animate.css'), 'scroll'],
    ['Lenis', () => (window.lenis || document.documentElement.classList.contains('lenis')) && (window.lenis?.version || 'lenis'), 'scroll'],
    ['Locomotive Scroll', () => (window.LocomotiveScroll || document.querySelector('[data-scroll-container]')) && '?', 'scroll'],
    ['Rellax', () => window.Rellax && '?', 'scroll'],
    ['Sal.js', () => document.querySelector('[data-sal]') && 'data-sal', 'scroll'],
    ['Splitting.js', () => (window.Splitting || document.querySelector('[data-splitting]')) && '?', 'text'],
    ['SplitType', () => window.SplitType && '?', 'text'],
    ['Typed.js', () => window.Typed && '?', 'text'],
    ['Three.js', () => window.__THREE__ || window.THREE?.REVISION, '3d'],
    ['Babylon.js', () => window.BABYLON?.Engine?.Version, '3d'],
    ['PixiJS', () => window.PIXI?.VERSION || (window.__PIXI_APP__ && '?'), '3d'],
    ['Spline', () => document.querySelector('spline-viewer') && 'spline-viewer', '3d'],
    ['Rive', () => (window.rive || document.querySelector('canvas[data-rive],rive-canvas')) && '?', '3d'],
    ['p5.js', () => window.p5?.VERSION || (window.p5 && '?'), '3d'],
    ['Matter.js', () => window.Matter?.version, '3d'],
    ['particles.js', () => window.pJSDom?.length && 'particles.js', '3d'],
    ['tsParticles', () => window.tsParticles?.version || (window.tsParticles && '?'), '3d'],
    ['Swiper', () => window.Swiper ? '?' : document.querySelector('.swiper-initialized,.swiper-container-initialized') && 'instance', 'ui'],
    ['Splide', () => window.Splide && '?', 'ui'],
    ['Slick', () => document.querySelector('.slick-initialized') && '?', 'ui'],
    ['Barba.js', () => window.barba?.version || (window.barba && '?'), 'transition'],
    ['Swup', () => window.swup && '?', 'transition'],
    ['Highway', () => window.Highway && '?', 'transition'],
    ['jQuery', () => window.jQuery?.fn?.jquery, 'framework'],
    ['React', () => window.React?.version || (document.querySelector('[data-reactroot]') || [...document.body?.children || []].some((c) => Object.keys(c).some((k) => k.startsWith('__react'))) ? 'detected' : null), 'framework'],
    ['Next.js', () => (window.__NEXT_DATA__ || window.next?.version || document.querySelector('script[src*="/_next/"]')) && (window.next?.version || '?'), 'framework'],
    ['Vue', () => window.Vue?.version || (document.querySelector('[data-v-app]') || window.__VUE__ ? '?' : null), 'framework'],
    ['Nuxt', () => (window.__NUXT__ || window.useNuxtApp || document.querySelector('#__nuxt')) && '?', 'framework'],
    ['Svelte', () => document.querySelector('[class*="svelte-"]') && '?', 'framework'],
    ['Astro', () => document.querySelector('astro-island') && '?', 'framework'],
    ['Angular', () => document.querySelector('[ng-version]')?.getAttribute('ng-version'), 'framework'],
    ['Alpine.js', () => window.Alpine?.version || (document.querySelector('[x-data]') && '?'), 'framework'],
    ['Gatsby', () => document.querySelector('#___gatsby') && '?', 'framework'],
    ['Tailwind CSS', () => (getComputedStyle(document.documentElement).getPropertyValue('--tw-ring-color') || document.querySelector('[class*="tw-"],.flex.items-center')) && '?', 'css'],
    ['Bootstrap', () => window.bootstrap?.Tooltip?.VERSION || (document.querySelector('.container .row .col, [class*="col-md-"]') && '?'), 'css'],
    ['Webflow', () => document.documentElement.dataset.wfPage && (window.Webflow ? 'IX2' : '?'), 'builder'],
    ['Framer', () => (document.querySelector('meta[name="generator"][content*="Framer"]') || document.querySelector('#__framer-badge-container,[data-framer-hydrate-v2]')) && '?', 'builder'],
    ['WordPress', () => document.querySelector('link[href*="wp-content"],script[src*="wp-includes"]') && '?', 'builder'],
    ['Elementor', () => (window.elementorFrontend?.config?.version) || (document.querySelector('.elementor') && '?'), 'builder'],
    ['Shopify', () => window.Shopify && (window.Shopify.theme?.name || '?'), 'builder'],
    ['Wix', () => (window.wixBiSession || document.querySelector('meta[name="generator"][content*="Wix"]')) && '?', 'builder'],
    ['Squarespace', () => (window.Static?.SQUARESPACE_CONTEXT) && '?', 'builder'],
  ];

  const detectLibraries = () => {
    const out = [];
    const gen = document.querySelector('meta[name="generator"]')?.content;
    for (const [name, test, category] of LIBS) {
      try {
        const v = test();
        if (v) out.push({ name, version: v === true ? '?' : String(v), category });
      } catch {}
    }
    if (gen && !out.some((l) => gen.toLowerCase().includes(l.name.toLowerCase())))
      out.push({ name: gen, version: '', category: 'generator' });
    return out;
  };

  // Extract live data from animation libraries
  const libraryData = () => {
    const d = {};
    // GSAP
    try {
      const g = window.gsap;
      if (g?.globalTimeline) {
        const tweens = g.globalTimeline.getChildren(true, true, false).slice(0, 600);
        const timelines = g.globalTimeline.getChildren(true, false, true).slice(0, 200);
        const desc = (t) => ({
          targets: (t.targets?.() || []).slice(0, 20).map((x) => (x?.nodeType === 1 ? sel(x) : safe(x, 1))),
          vars: safe(t.vars, 5),
          duration: t.duration?.(),
          delay: t.delay?.(),
          repeat: t.repeat?.(),
          yoyo: t.yoyo?.(),
          startTime: t.startTime?.(),
          progress: t.progress?.(),
          parentIsTimeline: !!(t.parent && t.parent !== g.globalTimeline),
        });
        d.gsap = {
          version: g.version,
          plugins: Object.keys(g.core?.globals?.() || {}).filter((k) => /Plugin|Trigger|Smoother|Flip|Split|Draggable|Observer|Inertia|Morph|Draw|Text/i.test(k)),
          tweens: tweens.map(desc),
          timelines: timelines.map((tl) => ({ vars: safe(tl.vars, 4), duration: tl.duration?.(), children: tl.getChildren?.(false, true, true).length })),
        };
        const ST = window.ScrollTrigger || g.core?.globals?.().ScrollTrigger;
        if (ST?.getAll) {
          d.gsap.scrollTriggers = ST.getAll()
            .slice(0, 300)
            .map((st) => {
              const vars = { ...st.vars };
              delete vars.animation;
              return {
                vars: safe(vars, 4),
                trigger: sel(st.trigger),
                pin: st.pin ? sel(st.pin) : null,
                start: st.start,
                end: st.end,
                animation: st.animation
                  ? { targets: (st.animation.targets?.() || []).slice(0, 10).map((x) => (x?.nodeType === 1 ? sel(x) : safe(x, 1))), vars: safe(st.animation.vars, 5), isTimeline: !st.animation.targets }
                  : null,
              };
            });
        }
      }
    } catch (e) {
      d.gsapError = String(e);
    }
    // anime.js
    try {
      if (window.anime?.running) d.anime = { version: window.anime.version, running: safe(window.anime.running, 5) };
    } catch {}
    // Lottie
    try {
      const L = window.lottie || window.bodymovin;
      const regs = L?.getRegisteredAnimations?.() || [];
      d.lottie = regs.slice(0, 40).map((a, i) => ({
        name: a.name || a.animationID || `lottie-${i}`,
        path: a.path || null,
        renderer: a.renderer?.rendererType || null,
        container: sel(a.wrapper),
        frames: a.totalFrames,
        fps: a.frameRate,
        loop: a.loop,
        autoplay: a.autoplay,
        animationData: a.animationData ? JSON.parse(JSON.stringify(a.animationData)) : null,
      }));
      document.querySelectorAll('lottie-player,dotlottie-player,dotlottie-wc,[data-animation-type="lottie"]').forEach((el) => {
        const src = el.getAttribute('src') || el.dataset.src;
        if (src) d.lottie.push({ name: src.split('/').pop(), path: abs(src), container: sel(el), animationData: null });
      });
    } catch {}
    // Webflow IX2
    try {
      const ix2 = window.Webflow?.require?.('ix2');
      const state = ix2?.store?.getState?.();
      if (state?.ixData) d.webflowIx2 = safe(state.ixData, 12);
    } catch {}
    // Framer appear animations + JSON script blocks
    try {
      const fa = document.querySelector('script[type="framer/appear"],#__framer__appearAnimationsContent');
      if (fa) d.framerAppear = fa.textContent;
    } catch {}
    // Swiper
    try {
      const sw = [...document.querySelectorAll('.swiper,.swiper-container')].filter((el) => el.swiper).slice(0, 30);
      if (sw.length) d.swiper = sw.map((el) => ({ el: sel(el), params: safe(el.swiper.originalParams || el.swiper.params, 3) }));
    } catch {}
    // ScrollReveal
    try {
      const store = window.sr?.store?.elements || window.ScrollReveal?.()?.store?.elements;
      if (store) d.scrollReveal = safe(Object.values(store).slice(0, 200).map((e) => ({ el: e.target || e.node, config: e.config })), 4);
    } catch {}
    // Particles
    try {
      if (window.pJSDom?.length) d.particlesJs = window.pJSDom.map((p) => safe(p.pJS?.particles ? { particles: p.pJS.particles, interactivity: p.pJS.interactivity } : p, 5));
      const ts = window.tsParticles?.dom?.();
      if (ts?.length) d.tsParticles = ts.map((c) => safe(c.actualOptions || c.options, 7));
    } catch {}
    // Lenis
    try {
      if (window.lenis?.options) d.lenis = safe(window.lenis.options, 2);
    } catch {}
    // Elementor entrance animations
    try {
      const els = [...document.querySelectorAll('[data-settings*="animation"]')].slice(0, 200);
      if (els.length) d.elementor = els.map((el) => ({ el: sel(el), settings: el.dataset.settings }));
    } catch {}
    // Spline / models
    try {
      const sp = [...document.querySelectorAll('spline-viewer')].map((el) => el.getAttribute('url'));
      if (sp.length) d.spline = sp.map((u) => abs(u));
    } catch {}
    return d;
  };

  // ---------------------------------------------------------------- collect
  const ANIM_ATTR = /^(data-(aos|sal|scroll|animate|animation|anim|motion|reveal|parallax|speed|lag|splitting|wow|w-id|framer-appear-id|delay|duration|easing|ease|gsap|stagger)|x-transition|wow-)/i;
  const ANIM_PROPS = /(^|-)(animation|transition|animation-timeline|view-timeline|scroll-timeline|timeline-scope|animation-range|offset-path|offset-distance|will-change|view-transition-name)/;

  const collect = (opts = {}) => {
    const t0 = performance.now();
    const { elements, shadowRoots } = allElements();
    const hooks = HOOKS();

    // ---- meta
    const metaTags = {};
    document.querySelectorAll('meta[name],meta[property]').forEach((m) => {
      metaTags[m.getAttribute('name') || m.getAttribute('property')] = m.content;
    });
    const meta = {
      url: location.href,
      origin: location.origin,
      host: location.host,
      title: document.title,
      lang: document.documentElement.lang,
      charset: document.characterSet,
      doctype: document.doctype ? `<!DOCTYPE ${document.doctype.name}${document.doctype.publicId ? ` PUBLIC "${document.doctype.publicId}"` : ''}${document.doctype.systemId ? ` "${document.doctype.systemId}"` : ''}>` : '',
      metaTags,
      canonical: document.querySelector('link[rel="canonical"]')?.href,
      manifest: document.querySelector('link[rel="manifest"]')?.href,
      favicon: document.querySelector('link[rel~="icon"]')?.href || abs('/favicon.ico'),
      jsonLd: [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent),
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollHeight: document.documentElement.scrollHeight },
      elementCount: elements.length,
      shadowRootCount: shadowRoots.length,
      deepMode: !!hooks,
      capturedAt: new Date().toISOString(),
    };

    // ---- rendered HTML (with declarative shadow DOM)
    let rendered;
    try {
      rendered = document.documentElement.getHTML
        ? document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots })
        : document.documentElement.outerHTML;
      rendered = `${meta.doctype || '<!DOCTYPE html>'}\n<html${[...document.documentElement.attributes].map((a) => ` ${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join('')}>\n${rendered}\n</html>`;
    } catch {
      rendered = document.documentElement.outerHTML;
    }

    // ---- stylesheets
    const sheets = allSheets(shadowRoots);
    const stylesheets = sheets.map(({ sheet, kind, owner }, i) => {
      const rules = readRules(sheet);
      return {
        index: i,
        kind,
        href: sheet.href || null,
        media: sheet.media?.mediaText || '',
        owner: owner ? sel(owner) : null,
        readable: !!rules,
        text: rules ? [...rules].map((r) => r.cssText).join('\n') : null,
        rawText: owner?.localName === 'style' ? owner.textContent : null,
        ruleCount: rules ? rules.length : null,
      };
    });

    // ---- scripts
    const scripts = [];
    const scriptRoots = [document, ...shadowRoots];
    for (const root of scriptRoots)
      root.querySelectorAll('script').forEach((s) => {
        scripts.push({
          src: s.src || null,
          type: s.type || 'text/javascript',
          module: s.type === 'module',
          async: s.async,
          defer: s.defer,
          id: s.id || null,
          text: s.src ? null : s.textContent,
        });
      });
    const preloads = [...document.querySelectorAll('link[rel="modulepreload"],link[rel="preload"][as="script"],link[rel="prefetch"]')].map((l) => l.href);
    const resources = performance.getEntriesByType('resource').map((r) => ({
      url: r.name,
      initiator: r.initiatorType,
      size: r.transferSize || r.encodedBodySize || 0,
      duration: Math.round(r.duration),
    }));

    // ---- CSS rules: keyframes, animated rules, state rules, @property, @font-face, scroll-driven, view transitions
    const keyframes = [];
    const animatedRules = [];
    const stateRules = [];
    const properties = [];
    const fontFaces = [];
    const scrollDriven = [];
    const viewTransitions = [];
    const startingStyles = [];
    const rootVars = new Map();
    const motionDurations = new Map();
    const motionEasings = new Map();
    const STATE = /:(hover|focus|focus-visible|focus-within|active|checked|target|open)\b|\[(aria-expanded|data-state|open)/;

    sheets.forEach(({ sheet }, si) => {
      const src = sheet.href || `inline #${si}`;
      walkRules(readRules(sheet), (r, ctx) => {
        if (r instanceof CSSKeyframesRule) {
          keyframes.push({ name: r.name, cssText: wrapCtx(r.cssText, ctx), source: src, steps: r.cssRules.length });
        } else if (window.CSSPropertyRule && r instanceof CSSPropertyRule) {
          properties.push({ name: r.name, cssText: r.cssText, source: src });
        } else if (r instanceof CSSFontFaceRule) {
          const family = r.style.getPropertyValue('font-family').replace(/["']/g, '').trim();
          const srcs = [];
          for (const m of r.style.getPropertyValue('src').matchAll(urlRe)) srcs.push(abs(m[2], sheet.href || location.href));
          fontFaces.push({ family, weight: r.style.getPropertyValue('font-weight'), style: r.style.getPropertyValue('font-style'), display: r.style.getPropertyValue('font-display'), srcs, cssText: r.cssText, source: src });
        } else if (window.CSSStartingStyleRule && r instanceof CSSStartingStyleRule) {
          startingStyles.push({ cssText: wrapCtx(r.cssText, ctx), source: src });
        } else if (r instanceof CSSStyleRule) {
          const st = r.style;
          const props = [];
          for (let i = 0; i < st.length; i++) {
            const p = st[i];
            if (ANIM_PROPS.test(p)) props.push(p);
            if (p.startsWith('--') && /^(:root|html|:host|body)\b/.test(r.selectorText)) rootVars.set(p, st.getPropertyValue(p).trim());
          }
          const isState = STATE.test(r.selectorText);
          const text = wrapCtx(r.cssText, ctx);
          if (props.length) {
            const entry = { selector: r.selectorText, cssText: text, props: [...new Set(props.map((p) => p.replace(/-(name|duration|timing-function|delay|iteration-count|direction|fill-mode|play-state|property|behavior|composition|range-start|range-end)$/, '')))], source: src };
            animatedRules.push(entry);
            if (props.some((p) => /animation-timeline|view-timeline|scroll-timeline|animation-range|timeline-scope/.test(p)) || /\b(scroll|view)\(/.test(st.getPropertyValue('animation-timeline')))
              scrollDriven.push(entry);
            const dur = st.getPropertyValue('transition-duration') || st.getPropertyValue('animation-duration');
            if (dur) dur.split(',').forEach((d) => inc(motionDurations, d.trim()));
            const ease = st.getPropertyValue('transition-timing-function') || st.getPropertyValue('animation-timing-function');
            if (ease) ease.split(/,(?![^(]*\))/).forEach((e) => inc(motionEasings, e.trim()));
          }
          if (isState && st.length) stateRules.push({ selector: r.selectorText, cssText: text, source: src });
          if (/::view-transition/.test(r.selectorText)) viewTransitions.push({ cssText: text, source: src });
        } else if (r.constructor?.name === 'CSSViewTransitionRule') {
          viewTransitions.push({ cssText: r.cssText, source: src });
        }
      });
    });

    // ---- per-element scan (computed): animations, transitions, design tokens, assets
    const animatedElements = [];
    const colors = new Map();
    const bgColors = new Map();
    const textColors = new Map();
    const borderColors = new Map();
    const fonts = new Map();
    const fontSizes = new Map();
    const fontWeights = new Map();
    const lineHeights = new Map();
    const letterSpacings = new Map();
    const radii = new Map();
    const shadows = new Map();
    const gradients = new Map();
    const spacing = new Map();
    const bgImages = new Map();
    const contrastPairs = new Map();
    const dataAttrs = [];
    const smil = [];
    const canvases = [];
    const LIMIT = opts.elementLimit || 15000;

    const bgOf = (el) => {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const c = getComputedStyle(cur).backgroundColor;
        const h = toHex(c);
        if (h && h.length === 7) return h;
        cur = cur.parentElement || cur.getRootNode()?.host;
      }
      return '#ffffff';
    };

    let scanned = 0;
    for (const el of elements) {
      if (SKIP_TAGS.has(el.tagName)) continue;
      if (scanned++ > LIMIT) break;
      let cs;
      try {
        cs = getComputedStyle(el);
      } catch {
        continue;
      }
      // animation attrs
      if (dataAttrs.length < 600) {
        const attrs = {};
        for (const a of el.attributes) if (ANIM_ATTR.test(a.name)) attrs[a.name] = a.value;
        const animCls = [...el.classList].filter((c) => /^(animate__|wow$|aos-|reveal|fade|slide|zoom|motion-|animate-)/.test(c));
        if (animCls.length) attrs.class = animCls.join(' ');
        if (Object.keys(attrs).length) dataAttrs.push({ el: sel(el), attrs });
      }
      if (el instanceof SVGAnimationElement || /^(animate|animateTransform|animateMotion|set)$/.test(el.localName)) {
        if (smil.length < 300) smil.push({ el: sel(el.closest('svg') || el), markup: el.outerHTML });
      }
      if (el.localName === 'canvas' && canvases.length < 50) canvases.push({ el: sel(el), w: el.width, h: el.height });

      const an = cs.animationName;
      const tDur = cs.transitionDuration;
      const hasTransition = tDur && tDur.split(',').some((d) => parseFloat(d) > 0);
      const timeline = cs.animationTimeline;
      const hasAnim = an && an !== 'none';
      const willChange = cs.willChange !== 'auto' ? cs.willChange : null;
      const offsetPath = cs.offsetPath && cs.offsetPath !== 'none' ? cs.offsetPath : null;
      if ((hasAnim || hasTransition || willChange || offsetPath || (timeline && timeline !== 'auto')) && animatedElements.length < 3000) {
        const entry = { el: sel(el) };
        if (hasAnim)
          entry.animation = {
            name: an,
            duration: cs.animationDuration,
            timing: cs.animationTimingFunction,
            delay: cs.animationDelay,
            iterations: cs.animationIterationCount,
            direction: cs.animationDirection,
            fill: cs.animationFillMode,
            playState: cs.animationPlayState,
            timeline: timeline !== 'auto' ? timeline : undefined,
            range: cs.animationRange && cs.animationRange !== 'normal' ? cs.animationRange : undefined,
          };
        if (hasTransition) entry.transition = { property: cs.transitionProperty, duration: tDur, timing: cs.transitionTimingFunction, delay: cs.transitionDelay, behavior: cs.transitionBehavior };
        if (willChange) entry.willChange = willChange;
        if (offsetPath) entry.offsetPath = offsetPath;
        if (cs.viewTimelineName && cs.viewTimelineName !== 'none') entry.viewTimeline = cs.viewTimelineName;
        if (cs.viewTransitionName && cs.viewTransitionName !== 'none') entry.viewTransitionName = cs.viewTransitionName;
        animatedElements.push(entry);
        if (hasAnim) cs.animationDuration.split(',').forEach((d) => inc(motionDurations, d.trim()));
        if (hasTransition) tDur.split(',').forEach((d) => inc(motionDurations, d.trim()));
        (hasAnim ? cs.animationTimingFunction : cs.transitionTimingFunction)?.split(/,(?![^(]*\))/).forEach((e) => hasAnim || hasTransition ? inc(motionEasings, e.trim()) : 0);
      }

      // design tokens (visible elements only)
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const tag = el.localName;
      const fg = toHex(cs.color);
      const bg = toHex(cs.backgroundColor);
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (hasText && fg) {
        inc(textColors, fg);
        inc(colors, fg, { usage: 'text' });
        if (contrastPairs.size < 400) {
          const bgc = bg && bg.length === 7 ? bg : bgOf(el.parentElement || el);
          inc(contrastPairs, `${fg}|${bgc}`, { sample: sel(el) });
        }
        const fam = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
        inc(fonts, fam, { weights: cs.fontWeight, sizes: cs.fontSize, tags: tag, stack: cs.fontFamily });
        inc(fontSizes, cs.fontSize, { tags: tag });
        inc(fontWeights, cs.fontWeight);
        inc(lineHeights, cs.lineHeight);
        if (cs.letterSpacing !== 'normal') inc(letterSpacings, cs.letterSpacing);
      }
      if (bg) {
        inc(bgColors, bg, null, Math.max(1, Math.round((Math.min(rect.width, innerWidth) * Math.min(rect.height, innerHeight * 2)) / 5000)));
        inc(colors, bg, { usage: 'background' });
      }
      if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') {
        const bc = toHex(cs.borderTopColor);
        if (bc) {
          inc(borderColors, bc);
          inc(colors, bc, { usage: 'border' });
        }
      }
      if (el instanceof SVGElement) {
        const f = toHex(cs.fill);
        if (f && cs.fill !== 'none') inc(colors, f, { usage: 'svg' });
      }
      if (cs.borderRadius && cs.borderRadius !== '0px') inc(radii, cs.borderRadius);
      if (cs.boxShadow && cs.boxShadow !== 'none') inc(shadows, cs.boxShadow);
      const bi = cs.backgroundImage;
      if (bi && bi !== 'none') {
        if (/gradient\(/.test(bi)) inc(gradients, bi);
        for (const m of bi.matchAll(urlRe)) inc(bgImages, abs(m[2]), { el: sel(el) });
      }
      for (const p of ['paddingTop', 'paddingLeft', 'marginTop', 'marginBottom', 'rowGap', 'columnGap']) {
        const v = cs[p];
        if (v && v !== '0px' && v !== 'normal' && v !== 'auto') inc(spacing, v);
      }
    }

    // ---- running animations (WAAPI + CSS animations/transitions)
    const running = [];
    try {
      for (const a of document.getAnimations()) {
        running.push(describeAnimation(a));
        if (running.length > 800) break;
      }
    } catch {}

    // ---- CSS variables
    const rootCs = getComputedStyle(document.documentElement);
    const cssVars = [...rootVars.keys()].slice(0, 2000).map((name) => ({ name, value: rootCs.getPropertyValue(name).trim() || rootVars.get(name) }));

    // ---- assets
    const images = new Map();
    const addImg = (url, info) => {
      if (!url || url.startsWith('data:') && url.length > 300000) return;
      url = abs(url);
      if (!images.has(url)) images.set(url, info);
    };
    for (const root of [document, ...shadowRoots]) {
      root.querySelectorAll('img').forEach((img) => {
        addImg(img.currentSrc || img.src, { kind: 'img', alt: img.alt, w: img.naturalWidth, h: img.naturalHeight, el: sel(img) });
        (img.srcset || '').split(',').forEach((c) => {
          const u = c.trim().split(/\s+/)[0];
          if (u) addImg(u, { kind: 'srcset', alt: img.alt, el: sel(img) });
        });
      });
      root.querySelectorAll('picture source[srcset]').forEach((s) =>
        s.srcset.split(',').forEach((c) => {
          const u = c.trim().split(/\s+/)[0];
          if (u) addImg(u, { kind: 'picture', type: s.type });
        })
      );
      root.querySelectorAll('svg image').forEach((i) => addImg(i.getAttribute('href') || i.getAttribute('xlink:href'), { kind: 'svg-image' }));
    }
    for (const [u, e] of bgImages) addImg(u, { kind: 'background', el: [...(e.el || [])][0] });
    document.querySelectorAll('link[rel~="icon"],link[rel="apple-touch-icon"],link[rel="mask-icon"]').forEach((l) => addImg(l.href, { kind: 'icon', sizes: l.sizes?.value }));
    if (metaTags['og:image']) addImg(metaTags['og:image'], { kind: 'og:image' });
    if (metaTags['twitter:image']) addImg(metaTags['twitter:image'], { kind: 'twitter:image' });

    const svgs = [];
    const svgSeen = new Set();
    for (const root of [document, ...shadowRoots]) {
      root.querySelectorAll('svg').forEach((svg) => {
        if (svg.parentElement?.closest('svg') || svgs.length >= 400) return;
        const markup = svg.outerHTML;
        if (svgSeen.has(markup) || markup.length > 400000) return;
        svgSeen.add(markup);
        const r = svg.getBoundingClientRect();
        svgs.push({ el: sel(svg), markup, w: Math.round(r.width), h: Math.round(r.height), sprite: !!svg.querySelector('symbol') });
      });
    }
    // sprite symbols as standalone icons
    document.querySelectorAll('svg symbol[id]').forEach((s) => {
      if (svgs.length >= 600) return;
      const vb = s.getAttribute('viewBox');
      svgs.push({ el: '#' + s.id, markup: `<svg xmlns="http://www.w3.org/2000/svg"${vb ? ` viewBox="${vb}"` : ''}>${s.innerHTML}</svg>`, w: 0, h: 0, symbol: s.id });
    });

    const videos = [];
    document.querySelectorAll('video').forEach((v) => {
      const srcs = [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)].filter(Boolean);
      videos.push({ el: sel(v), srcs: [...new Set(srcs.map((s) => abs(s)))], poster: v.poster ? abs(v.poster) : null, autoplay: v.autoplay, loop: v.loop, muted: v.muted });
    });
    const audio = [...document.querySelectorAll('audio')].map((a) => ({ el: sel(a), src: a.currentSrc || a.src }));
    const iframes = [...document.querySelectorAll('iframe')].map((f) => ({ src: f.src, el: sel(f) }));
    const links = [...new Set([...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => /^https?:/.test(h)))].slice(0, 2000);
    const dataScripts = [...document.querySelectorAll('script[type]:not([type="text/javascript"]):not([type="module"]):not([src])')]
      .filter((s) => !/javascript|ecmascript|ld\+json/.test(s.type))
      .slice(0, 50)
      .map((s) => ({ type: s.type, id: s.id || null, text: s.textContent.slice(0, 2000000) }));

    const hookData = hooks
      ? {
          shaders: hooks.shaders,
          waapi: hooks.waapi,
          cssInJs: hooks.cssInJs,
          gsap: hooks.gsap,
          anime: hooks.anime,
          intersection: hooks.intersection,
          rafCalls: hooks.rafCalls,
          closedShadowRoots: hooks.closedHosts.length,
        }
      : null;

    const result = {
      meta,
      html: { rendered },
      stylesheets,
      scripts,
      preloads,
      resources,
      dataScripts,
      libraries: detectLibraries(),
      animations: {
        keyframes,
        animatedRules,
        stateRules: stateRules.slice(0, 1500),
        properties,
        scrollDriven,
        viewTransitions,
        startingStyles,
        elements: animatedElements,
        running,
        dataAttrs,
        smil,
        canvases,
        libraryData: libraryData(),
        hooks: hookData,
        motionTokens: { durations: mapToList(motionDurations, 40), easings: mapToList(motionEasings, 40) },
      },
      design: {
        cssVars,
        colors: mapToList(colors, 120),
        textColors: mapToList(textColors, 40),
        bgColors: mapToList(bgColors, 40),
        borderColors: mapToList(borderColors, 30),
        contrastPairs: mapToList(contrastPairs, 60),
        fonts: mapToList(fonts, 30),
        fontFaces,
        fontSizes: mapToList(fontSizes, 40),
        fontWeights: mapToList(fontWeights, 20),
        lineHeights: mapToList(lineHeights, 30),
        letterSpacings: mapToList(letterSpacings, 20),
        radii: mapToList(radii, 30),
        shadows: mapToList(shadows, 30),
        gradients: mapToList(gradients, 40),
        spacing: mapToList(spacing, 40),
      },
      assets: {
        images: [...images].map(([url, info]) => ({ url, ...info })),
        svgs,
        videos,
        audio,
        iframes,
      },
      links,
      timing: Math.round(performance.now() - t0),
    };
    return JSON.parse(JSON.stringify(result, (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)));
  };

  // ---------------------------------------------------------------- animations: describe + recorder
  function describeAnimation(a) {
    const eff = a.effect;
    let keyframes = null;
    let timing = null;
    try {
      keyframes = eff?.getKeyframes?.().map((k) => {
        const o = {};
        for (const [key, val] of Object.entries(k)) {
          if (key === 'computedOffset' || (key === 'composite' && val === 'auto')) continue;
          o[key] = val;
        }
        return o;
      });
    } catch {}
    try {
      const t = eff?.getTiming?.();
      if (t) timing = { duration: t.duration, delay: t.delay, endDelay: t.endDelay, iterations: t.iterations, direction: t.direction, easing: t.easing, fill: t.fill, iterationStart: t.iterationStart };
    } catch {}
    let timelineType = 'document';
    let timelineInfo = null;
    try {
      const tl = a.timeline;
      if (window.ViewTimeline && tl instanceof ViewTimeline) {
        timelineType = 'view';
        timelineInfo = { subject: sel(tl.subject), axis: tl.axis };
      } else if (window.ScrollTimeline && tl instanceof ScrollTimeline) {
        timelineType = 'scroll';
        timelineInfo = { source: sel(tl.source), axis: tl.axis };
      }
    } catch {}
    return {
      type: a.constructor?.name || 'Animation',
      name: a.animationName || a.transitionProperty || a.id || '',
      target: sel(eff?.target),
      pseudo: eff?.pseudoElement || null,
      keyframes,
      timing,
      composite: eff?.composite,
      playState: a.playState,
      playbackRate: a.playbackRate,
      currentTime: typeof a.currentTime === 'number' ? Math.round(a.currentTime) : a.currentTime?.toString?.() ?? null,
      timeline: timelineType,
      timelineInfo,
    };
  }

  const TRACK_PROPS = ['transform', 'translate', 'rotate', 'scale', 'opacity', 'filter', 'clip-path', 'width', 'height', 'top', 'left', 'right', 'bottom', 'background-color', 'color', 'stroke-dashoffset', 'stroke-dasharray', 'visibility', 'border-radius', 'box-shadow', 'backdrop-filter', 'mask-position', 'background-position', 'font-size', 'letter-spacing', 'offset-distance'];
  let rec = null;

  const recStart = () => {
    if (rec) return { running: true };
    const state = {
      t0: performance.now(),
      anims: new Map(),
      events: [],
      tracks: new Map(),
      classChanges: [],
      observers: [],
      listeners: [],
      interval: null,
      onEvt: null,
    };
    const now = () => Math.round(performance.now() - state.t0);
    const poll = () => {
      try {
        for (const a of document.getAnimations()) {
          if (!state.anims.has(a)) state.anims.set(a, { firstSeen: now(), d: describeAnimation(a) });
        }
      } catch {}
    };
    const onEvt = (e) => {
      if (state.events.length < 5000)
        state.events.push({ t: now(), type: e.type, name: e.animationName || e.propertyName || '', target: sel(e.composedPath?.()[0] || e.target), pseudo: e.pseudoElement || '' });
      poll();
    };
    state.onEvt = onEvt;
    for (const type of ['animationstart', 'animationiteration', 'animationend', 'transitionrun', 'transitionend']) {
      document.addEventListener(type, onEvt, true);
      state.listeners.push(type);
    }
    const onMut = (muts) => {
      const t = now();
      for (const m of muts) {
        const el = m.target;
        if (m.attributeName === 'class') {
          if (state.classChanges.length < 4000) {
            const before = new Set((m.oldValue || '').split(/\s+/).filter(Boolean));
            const after = new Set([...el.classList]);
            const added = [...after].filter((c) => !before.has(c));
            const removed = [...before].filter((c) => !after.has(c));
            if (added.length || removed.length) state.classChanges.push({ t, target: sel(el), added, removed });
          }
          continue;
        }
        let tr = state.tracks.get(el);
        if (!tr) {
          if (state.tracks.size >= 400) continue;
          tr = { selector: sel(el), samples: [], last: '' };
          state.tracks.set(el, tr);
        }
        if (tr.samples.length >= 900) continue;
        const props = {};
        for (const p of TRACK_PROPS) {
          const v = el.style.getPropertyValue(p);
          if (v) props[p] = v;
        }
        const sig = JSON.stringify(props);
        if (sig === tr.last) continue;
        tr.last = sig;
        tr.samples.push({ t, props });
      }
    };
    const mo = new MutationObserver(onMut);
    const opts = { attributes: true, attributeFilter: ['style', 'class'], attributeOldValue: true, subtree: true };
    mo.observe(document.documentElement, opts);
    allElements().shadowRoots.forEach((r) => mo.observe(r, opts));
    state.observers.push(mo);
    // also sample canvas/raf-driven inline styles each frame for elements already tracked
    state.interval = setInterval(poll, 80);
    poll();
    rec = state;
    return { running: true };
  };

  const recStatus = () =>
    rec
      ? { running: true, elapsed: Math.round(performance.now() - rec.t0), animations: rec.anims.size, events: rec.events.length, tracks: rec.tracks.size, classChanges: rec.classChanges.length }
      : { running: false };

  const recStop = () => {
    if (!rec) return null;
    const state = rec;
    rec = null;
    clearInterval(state.interval);
    state.observers.forEach((o) => o.disconnect());
    // final poll
    try {
      for (const a of document.getAnimations()) if (!state.anims.has(a)) state.anims.set(a, { firstSeen: Math.round(performance.now() - state.t0), d: describeAnimation(a) });
    } catch {}
    for (const type of state.listeners) document.removeEventListener(type, state.onEvt, true);
    const tracks = [...state.tracks.values()]
      .filter((t) => t.samples.length >= 3)
      .map((t) => ({ selector: t.selector, samples: t.samples }));
    const out = {
      duration: Math.round(performance.now() - state.t0),
      animations: [...state.anims.values()].map((x) => ({ firstSeen: x.firstSeen, ...x.d })),
      events: state.events,
      tracks,
      classChanges: state.classChanges,
    };
    return JSON.parse(JSON.stringify(out, (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)));
  };

  // Replay helper: briefly flash elements that use a given keyframes name / selector
  const highlight = (selector) => {
    try {
      const els = [...document.querySelectorAll(selector)].slice(0, 50);
      els.forEach((el) => {
        el.animate([{ outline: '3px solid #ff3d7f', outlineOffset: '2px' }, { outline: '3px solid transparent', outlineOffset: '6px' }], { duration: 1200, iterations: 2 });
      });
      els[0]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return els.length;
    } catch {
      return 0;
    }
  };

  const replay = (selector) => {
    try {
      const els = [...document.querySelectorAll(selector)].slice(0, 50);
      for (const el of els) {
        for (const a of el.getAnimations()) {
          a.cancel();
          a.play();
        }
        const an = el.style.animation;
        el.style.animation = 'none';
        void el.offsetWidth;
        el.style.animation = an;
      }
      return els.length;
    } catch {
      return 0;
    }
  };

  // ---------------------------------------------------------------- responsive snapshot (one per viewport width)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const TYPE_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'button', 'li', 'small', 'label', 'blockquote', 'figcaption']);

  const snapshot = async ({ scroll = true, conditions = [] } = {}) => {
    const startY = scrollY;
    if (scroll) {
      // walk the page so lazy images, reveal animations and late chunks load at this width
      const H = document.documentElement.scrollHeight;
      const step = Math.max(200, innerHeight * 0.85);
      for (let y = 0, i = 0; y < H && i < 30; y += step, i++) {
        window.scrollTo(0, y);
        await wait(90);
      }
      window.scrollTo(0, 0);
      await wait(400);
    }
    const { elements } = allElements();
    const items = [];
    const typo = new Map();
    const anims = new Set();
    let n = 0;
    for (const el of elements) {
      if (SKIP_TAGS.has(el.tagName)) continue;
      if (el instanceof SVGElement && el.localName !== 'svg') continue;
      if (n++ > 5000) break;
      let cs;
      try {
        cs = getComputedStyle(el);
      } catch {
        continue;
      }
      const r = el.getBoundingClientRect();
      const vis = cs.display !== 'none' && cs.visibility !== 'hidden' && (r.width > 0 || r.height > 0);
      const o = { s: sel(el), v: vis ? 1 : 0, d: cs.display };
      if (vis) {
        o.x = Math.round(r.left);
        o.y = Math.round(r.top + scrollY);
        o.w = Math.round(r.width);
        o.h = Math.round(r.height);
        if (cs.display.includes('flex')) {
          o.fd = cs.flexDirection;
          o.fw = cs.flexWrap;
        }
        if (cs.display.includes('grid')) o.gc = cs.gridTemplateColumns.split(/\s+(?![^(]*\))/).filter(Boolean).length;
        if (cs.position === 'fixed' || cs.position === 'sticky') o.p = cs.position;
        const hasText = [...el.childNodes].some((t) => t.nodeType === 3 && t.textContent.trim());
        if (hasText) {
          o.fs = cs.fontSize;
          o.lh = cs.lineHeight;
          if (TYPE_TAGS.has(el.localName)) {
            const m = typo.get(el.localName) || new Map();
            m.set(cs.fontSize + '|' + cs.lineHeight + '|' + cs.fontWeight, (m.get(cs.fontSize + '|' + cs.lineHeight + '|' + cs.fontWeight) || 0) + 1);
            typo.set(el.localName, m);
          }
        }
        if (cs.animationName && cs.animationName !== 'none') cs.animationName.split(',').forEach((a) => anims.add(`CSSAnimation:${a.trim()}@${o.s}`));
      }
      items.push(o);
    }
    try {
      for (const a of document.getAnimations()) anims.add(`${a.constructor.name}:${a.animationName || a.transitionProperty || a.id || ''}@${sel(a.effect?.target)}`);
    } catch {}
    const typography = {};
    for (const [tag, m] of typo) {
      const [best] = [...m].sort((a, b) => b[1] - a[1]);
      const [fs, lh, fw] = best[0].split('|');
      typography[tag] = { fontSize: fs, lineHeight: lh, fontWeight: fw, count: [...m.values()].reduce((s, x) => s + x, 0) };
    }
    const media = conditions.map((c) => {
      try {
        return matchMedia(c).matches;
      } catch {
        return null;
      }
    });
    // structural hash (tags + text), ignoring inline styles/classes that animations keep changing
    let h = 2166136261;
    let count = 0;
    const tw = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let nd = tw.nextNode(); nd; nd = tw.nextNode()) {
      const str = nd.nodeType === 1 ? nd.localName : nd.textContent.trim();
      if (!str || nd.parentElement?.localName === 'script' || nd.parentElement?.localName === 'style') continue;
      count++;
      for (let i = 0; i < str.length; i += 3) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    }
    const out = {
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      scrollHeight: document.documentElement.scrollHeight,
      items,
      typography,
      animations: [...anims].slice(0, 2000),
      media,
      htmlHash: `${count}-${(h >>> 0).toString(36)}`,
    };
    window.scrollTo(0, startY);
    return out;
  };

  const outerHtml = () => {
    const { shadowRoots } = allElements();
    let body;
    try {
      body = document.documentElement.getHTML ? document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots }) : document.documentElement.innerHTML;
    } catch {
      body = document.documentElement.innerHTML;
    }
    return `<!DOCTYPE html>\n<html${[...document.documentElement.attributes].map((a) => ` ${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join('')}>\n${body}\n</html>`;
  };

  // link text collapsed to one line; sites that roll the label on hover (Framer, Webflow) repeat it: "About About" → "About"
  const oneCopy = (t) => {
    t = t.replace(/\s+/g, ' ').trim();
    const h = t.length >> 1;
    return t.length > 2 && t.length % 2 === 1 && t[h] === ' ' && t.slice(0, h) === t.slice(h + 1) ? t.slice(0, h) : t;
  };

  // links with their area (nav / header / footer / page) for multi-page discovery
  const links = () => {
    const out = [];
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href]')) {
      if (out.length > 3000) break;
      const href = a.href;
      if (!/^https?:/.test(href)) continue;
      const area = a.closest('nav,[role="navigation"]') ? 'nav' : a.closest('header,[role="banner"]') ? 'header' : a.closest('footer,[role="contentinfo"]') ? 'footer' : 'page';
      const key = href + '|' + area;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ href, area, text: oneCopy(a.innerText || a.getAttribute('aria-label') || a.title || '').slice(0, 80) });
    }
    return out;
  };

  // scroll the whole page slowly (lazy content, scroll-triggered animations), then back to the top
  const autoScroll = async ({ step = 0.7, delay = 180, max = 80 } = {}) => {
    const H = () => document.documentElement.scrollHeight;
    let y = 0;
    for (let i = 0; i < max && y < H() - innerHeight; i++) {
      y += Math.max(200, innerHeight * step);
      window.scrollTo(0, y);
      await wait(delay);
    }
    await wait(Math.max(600, delay * 2));
    window.scrollTo(0, 0);
    await wait(Math.max(500, delay));
    return { height: H() };
  };

  // ---------------------------------------------------------------- hover pass (the panel moves the real mouse through DevTools)
  let hoverList = [];
  // :hover selectors from every readable stylesheet → the element the pointer has to be over
  const hoverBases = () => {
    const out = new Set();
    const walk = (rules) => {
      for (const r of rules || []) {
        if (out.size > 400) return;
        if (r.cssRules && !r.selectorText) walk(r.cssRules);
        const st = r.selectorText;
        if (!st || !st.includes(':hover')) continue;
        for (const part of st.split(',')) {
          const i = part.indexOf(':hover');
          if (i < 0) continue;
          const base = part.slice(0, i).replace(/::?[a-z-]+(\([^)]*\))?$/i, '').trim();
          if (base && !/[>+~]\s*$/.test(base)) out.add(base);
        }
      }
    };
    for (const sh of [...document.styleSheets, ...(document.adoptedStyleSheets || [])]) {
      try {
        walk(sh.cssRules);
      } catch {}
    }
    return [...out];
  };

  const hoverTargets = ({ max = 28, perKind = 2 } = {}) => {
    const score = new Map();
    const bump = (el, n) => score.set(el, Math.max(score.get(el) || 0, n));
    for (const b of hoverBases()) {
      try {
        document.querySelectorAll(b).forEach((el) => bump(el, 3));
      } catch {}
    }
    document.querySelectorAll('button, [role="button"], summary, input[type="submit"], input[type="button"]').forEach((el) => bump(el, 2));
    document.querySelectorAll('a[href]').forEach((el) => bump(el, el.closest('nav,header,[role="navigation"]') ? 2 : 1));
    document.querySelectorAll('[data-highlight], [data-hover], [data-w-id], [onmouseenter], [onmouseover]').forEach((el) => bump(el, 2));
    for (const el of document.body.querySelectorAll('*')) {
      if (score.size > 3000) break;
      if (!score.has(el) && getComputedStyle(el).cursor === 'pointer' && getComputedStyle(el.parentElement || el).cursor !== 'pointer') bump(el, 1);
    }
    const ok = [];
    for (const [el, s] of score) {
      if (el === document.body || el === document.documentElement) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || r.width * r.height > innerWidth * innerHeight * 0.9) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') continue;
      // the pointer over a child is also over its parent: keep the outermost target unless the child has its own :hover rule
      const up = el.parentElement?.closest('a[href], button, [role="button"]');
      if (up && score.has(up) && s < 3) continue;
      ok.push({ el, s, y: r.top + scrollY });
    }
    ok.sort((a, b) => b.s - a.s || a.y - b.y);
    const perSig = new Map();
    const picked = [];
    for (const t of ok) {
      const sig = t.el.tagName + '.' + [...t.el.classList].slice(0, 3).sort().join('.');
      const n = perSig.get(sig) || 0;
      if (n >= perKind) continue;
      perSig.set(sig, n + 1);
      picked.push(t);
      if (picked.length >= max) break;
    }
    picked.sort((a, b) => a.y - b.y); // walk the page top to bottom
    hoverList = picked.map((t) => t.el);
    return { count: hoverList.length, found: score.size };
  };

  // scroll target i into view and return where the pointer has to go (viewport CSS px)
  const hoverPrep = async (i) => {
    const el = hoverList[i];
    if (!el || !el.isConnected) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    await wait(160);
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return null;
    const x = Math.min(innerWidth - 2, Math.max(1, r.left + r.width / 2));
    const y = Math.min(innerHeight - 2, Math.max(1, r.top + Math.min(r.height / 2, 40)));
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) return null; // covered by something else
    return { x: Math.round(x), y: Math.round(y), sel: sel(el) };
  };

  Object.defineProperty(window, '__scraper', {
    value: { collect, recStart, recStop, recStatus, highlight, replay, snapshot, outerHtml, links, autoScroll, hoverTargets, hoverPrep, version: 5 },
    enumerable: false,
    configurable: true,
  });
})();
