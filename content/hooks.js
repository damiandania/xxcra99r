// "Deep mode" hooks — runs in the page (MAIN world) at document_start, before the site's own code.
// Records animation code that is otherwise lost once it has run: WebGL shaders, Element.animate()
// calls, CSS-in-JS rules, GSAP / anime.js calls, IntersectionObserver configs, closed shadow roots.
(() => {
  if (window.__scraperHooks) return;
  const MAX = 800;
  const H = {
    version: 1,
    startedAt: Date.now(),
    shaders: [],
    waapi: [],
    cssInJs: [],
    gsap: [],
    anime: [],
    intersection: [],
    rafCalls: 0,
    canvases: [],
    closedRoots: new WeakMap(),
    closedHosts: [],
  };
  Object.defineProperty(window, '__scraperHooks', { value: H, enumerable: false });

  const seen = new Set();
  const push = (list, item, key) => {
    if (list.length >= MAX) return;
    if (key) {
      if (seen.has(key)) return;
      seen.add(key);
    }
    list.push(item);
  };

  const stack = () => {
    const s = new Error().stack || '';
    return s
      .split('\n')
      .slice(3, 9)
      .map((l) => l.trim())
      .filter((l) => !l.includes('__scraper'))
      .join('\n');
  };

  const sel = (el) => {
    try {
      if (!el || el.nodeType !== 1) return null;
      if (el.id) return '#' + CSS.escape(el.id);
      const parts = [];
      let cur = el;
      for (let i = 0; cur && cur.nodeType === 1 && i < 4; i++) {
        let p = cur.localName;
        if (cur.id) {
          parts.unshift(p + '#' + CSS.escape(cur.id));
          break;
        }
        const cls = [...cur.classList].slice(0, 2);
        if (cls.length) p += '.' + cls.map((c) => CSS.escape(c)).join('.');
        parts.unshift(p);
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    } catch {
      return null;
    }
  };

  const safe = (v, depth = 4, seenObjs = new WeakSet()) => {
    if (v == null) return v;
    const t = typeof v;
    if (t === 'number') return Number.isFinite(v) ? v : String(v);
    if (t === 'string') return v.length > 20000 ? v.slice(0, 20000) + '…' : v;
    if (t === 'boolean') return v;
    if (t === 'function') return { __fn: Function.prototype.toString.call(v).slice(0, 4000) };
    if (t !== 'object') return String(v);
    if (v.nodeType === 1) return { __el: sel(v) };
    if (v.nodeType) return { __node: v.nodeName };
    if (v === window) return { __win: true };
    if (depth <= 0) return Array.isArray(v) ? `[Array(${v.length})]` : '[Object]';
    if (seenObjs.has(v)) return '[Circular]';
    seenObjs.add(v);
    if (Array.isArray(v) || v instanceof NodeList || v instanceof HTMLCollection)
      return Array.from(v).slice(0, 100).map((x) => safe(x, depth - 1, seenObjs));
    const o = {};
    let n = 0;
    for (const k of Object.keys(v)) {
      if (n++ > 120) break;
      try {
        o[k] = safe(v[k], depth - 1, seenObjs);
      } catch {
        o[k] = '[Unreadable]';
      }
    }
    return o;
  };

  const targetsOf = (t) => {
    try {
      if (typeof t === 'string') return [t];
      if (t?.nodeType === 1) return [sel(t)];
      if (t && typeof t.length === 'number') return Array.from(t).slice(0, 20).map((x) => (x?.nodeType === 1 ? sel(x) : safe(x, 1)));
      return [safe(t, 1)];
    } catch {
      return ['?'];
    }
  };

  // --- WebGL shaders ---------------------------------------------------------
  for (const Ctx of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!Ctx) continue;
    const orig = Ctx.prototype.shaderSource;
    Ctx.prototype.shaderSource = function (shader, source) {
      try {
        let type = 'shader';
        try {
          const st = this.getShaderParameter(shader, this.SHADER_TYPE);
          type = st === this.VERTEX_SHADER ? 'vertex' : st === this.FRAGMENT_SHADER ? 'fragment' : 'shader';
        } catch {}
        push(H.shaders, { type, source: String(source), api: Ctx.name, canvas: sel(this.canvas) }, String(source));
      } catch {}
      return orig.apply(this, arguments);
    };
  }

  // --- Element.animate (Web Animations API, used by Motion/Framer Motion etc.) -
  const origAnimate = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    try {
      const target = sel(this);
      const kf = safe(keyframes, 4);
      const op = safe(options, 3);
      const key = target + JSON.stringify(kf) + JSON.stringify(op);
      push(H.waapi, { target, keyframes: kf, options: op, stack: stack(), t: performance.now() }, key);
    } catch {}
    return origAnimate.apply(this, arguments);
  };

  // --- CSS-in-JS (insertRule / replaceSync / replace) --------------------------
  const sheetProto = CSSStyleSheet.prototype;
  const origInsert = sheetProto.insertRule;
  sheetProto.insertRule = function (rule) {
    try {
      push(H.cssInJs, { kind: 'insertRule', css: String(rule) }, 'ir' + rule);
    } catch {}
    return origInsert.apply(this, arguments);
  };
  for (const m of ['replace', 'replaceSync']) {
    const orig = sheetProto[m];
    if (!orig) continue;
    sheetProto[m] = function (text) {
      try {
        push(H.cssInJs, { kind: m, css: String(text) }, m + text);
      } catch {}
      return orig.apply(this, arguments);
    };
  }

  // --- Closed shadow roots -----------------------------------------------------
  const origAttach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const root = origAttach.apply(this, arguments);
    try {
      if (init?.mode === 'closed') {
        H.closedRoots.set(this, root);
        if (H.closedHosts.length < MAX) H.closedHosts.push(this);
      }
    } catch {}
    return root;
  };

  // --- IntersectionObserver (scroll reveal configs) -----------------------------
  const OrigIO = window.IntersectionObserver;
  if (OrigIO) {
    const Wrapped = function (cb, opts) {
      const io = new OrigIO(cb, opts);
      const rec = {
        options: safe(opts, 2),
        callback: Function.prototype.toString.call(cb).slice(0, 3000),
        targets: [],
        stack: stack(),
      };
      if (H.intersection.length < MAX) H.intersection.push(rec);
      const origObserve = io.observe.bind(io);
      io.observe = (el) => {
        if (rec.targets.length < 30) rec.targets.push(sel(el));
        return origObserve(el);
      };
      return io;
    };
    Wrapped.prototype = OrigIO.prototype;
    window.IntersectionObserver = Wrapped;
  }

  // --- requestAnimationFrame counter ------------------------------------------
  const origRaf = window.requestAnimationFrame;
  window.requestAnimationFrame = function (cb) {
    H.rafCalls++;
    return origRaf.call(window, cb);
  };

  // --- GSAP / anime.js / Lottie globals (traps for UMD builds) ------------------
  const wrapMethods = (obj, names, log, lib) => {
    for (const name of names) {
      const orig = obj?.[name];
      if (typeof orig !== 'function' || orig.__scraper) continue;
      const wrapped = function (...args) {
        try {
          if (lib === 'gsap') {
            const [targets, a, b, c] = args;
            const entry = { method: name, targets: targetsOf(targets), stack: stack(), t: performance.now() };
            if (name === 'fromTo') {
              entry.fromVars = safe(a, 5);
              entry.vars = safe(b, 5);
              entry.position = safe(c, 1);
            } else if (name === 'timeline') {
              entry.targets = [];
              entry.vars = safe(targets, 5);
            } else {
              entry.vars = safe(a, 5);
              entry.position = safe(b, 1);
            }
            push(log, entry);
          } else {
            push(log, { method: name, params: safe(args[0], 5), stack: stack(), t: performance.now() });
          }
        } catch {}
        const result = orig.apply(this, args);
        if (lib === 'gsap' && name === 'timeline' && result) {
          wrapMethods(result, ['to', 'from', 'fromTo', 'set'], log, 'gsap');
        }
        return result;
      };
      wrapped.__scraper = true;
      try {
        obj[name] = wrapped;
      } catch {}
    }
  };

  const trap = (globalName, onSet) => {
    let value = window[globalName];
    if (value) {
      onSet(value);
      return;
    }
    try {
      Object.defineProperty(window, globalName, {
        configurable: true,
        enumerable: true,
        get: () => value,
        set: (v) => {
          value = v;
          try {
            onSet(v);
          } catch {}
        },
      });
    } catch {}
  };

  trap('gsap', (g) => {
    wrapMethods(g, ['to', 'from', 'fromTo', 'set', 'timeline'], H.gsap, 'gsap');
    const TL = g?.core?.Timeline?.prototype;
    if (TL) wrapMethods(TL, ['to', 'from', 'fromTo', 'set'], H.gsap, 'gsap');
  });
  trap('ScrollTrigger', (ST) => wrapMethods(ST, ['create'], H.gsap, 'scrolltrigger'));
  trap('anime', (a) => {
    if (typeof a !== 'function' || a.__scraper) return;
    // anime is itself a function: wrap by proxy
    const proxied = new Proxy(a, {
      apply(target, thisArg, args) {
        try {
          push(H.anime, { method: 'anime', params: safe(args[0], 5), stack: stack(), t: performance.now() });
        } catch {}
        return Reflect.apply(target, thisArg, args);
      },
    });
    Object.defineProperty(window, 'anime', { configurable: true, enumerable: true, writable: true, value: proxied });
    wrapMethods(a, ['timeline'], H.anime, 'anime');
  });
})();
