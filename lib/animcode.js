// Turns everything collected about motion into reusable code: CSS @keyframes, transition rules,
// WAAPI calls, GSAP calls, Lottie files, shaders, library configs, JS snippets and recordings.
import { prettyCss, prettyJs, toJs, slug } from './util.js';

const ANIM_LIB_CATS = new Set(['animation', 'scroll', 'text', '3d', 'transition']);

const KW = [
  ['GSAP', /\b(gsap\.(to|from|fromTo|set|timeline|registerPlugin|matchMedia|context|quickTo|quickSetter|utils\.\w+)|TweenMax|TweenLite|TimelineMax|TimelineLite|ScrollTrigger\.(create|batch|refresh|matchMedia)|scrollTrigger\s*:|SplitText|ScrollSmoother|Flip\.(getState|from)|MotionPathPlugin|DrawSVGPlugin|MorphSVGPlugin|CustomEase)/g],
  ['Web Animations API', /\.animate\(\s*\[/g],
  ['Motion / Framer Motion', /\b(whileInView|whileHover|whileTap|useScroll|useTransform|useSpring|useMotionValue|useAnimate|useAnimation|AnimatePresence|layoutId|motion\.(div|span|section|a|img|li|ul|h[1-6]|p|button|svg|path|article|header|nav))\b/g],
  ['anime.js', /\banime(\.timeline)?\(\s*\{/g],
  ['Lottie', /\b(loadAnimation|bodymovin|DotLottie)\b/g],
  ['Smooth scroll', /\bnew\s+(Lenis|LocomotiveScroll)\b/g],
  ['requestAnimationFrame', /\brequestAnimationFrame\(/g],
  ['IntersectionObserver', /\bnew\s+IntersectionObserver\(/g],
  ['Three.js / WebGL', /\b(new\s+THREE\.\w+|ShaderMaterial|WebGLRenderer|gl_FragColor|fragmentShader|vertexShader)\b/g],
  ['CSS-in-JS keyframes', /\bkeyframes`|@keyframes\s+[\w-]+\s*\{/g],
  ['jQuery / Velocity', /\.(velocity|animate)\(\s*\{/g],
  ['Springs', /\b(stiffness|damping|bounce|mass)\s*:\s*[\d.]/g],
  ['Carousels', /\bnew\s+(Swiper|Splide|Glide|Flickity|EmblaCarousel)\b/g],
  ['Scroll listeners', /addEventListener\(\s*["']scroll["']/g],
];

const LIB_FILE = /(gsap|scrolltrigger|three(\.module)?|lottie|anime|jquery|swiper|lenis|locomotive|polyfill|react-dom|framework|webfont|recaptcha|gtag|analytics|gtm|hotjar|clarity|pixel|sentry)[\w.-]*\.m?js/i;

export function scanSnippets(code, { includeLibraries = false } = {}) {
  const out = [];
  const candidates = [];
  const mappedBundles = new Set(code.sources.map((s) => s.bundle));
  for (const s of code.sources) {
    if (s.nodeModules && !includeLibraries) continue;
    if (!/\.(m?[jt]sx?|vue|svelte|astro|css|scss)$/i.test(s.path)) continue;
    candidates.push({ name: `sources/${s.path}`, text: s.text, original: true });
  }
  for (const f of code.files) {
    if (f.kind !== 'js' || !f.text) continue;
    if (mappedBundles.has(f.url)) continue; // the original sources are better
    if (!includeLibraries && f.url && LIB_FILE.test(f.url.split('/').pop())) continue;
    candidates.push({ name: f.path, text: f.text, original: false });
  }
  for (const c of candidates) {
    const text = c.text;
    const lines = text.split('\n');
    const minified = text.length / lines.length > 300;
    const hits = [];
    for (const [lib, re] of KW) {
      re.lastIndex = 0;
      let m;
      let n = 0;
      while ((m = re.exec(text)) && n++ < 200) hits.push({ idx: m.index, lib, kw: m[0] });
    }
    if (!hits.length) continue;
    hits.sort((a, b) => a.idx - b.idx);
    const windows = [];
    if (minified) {
      for (const h of hits) {
        const start = Math.max(0, h.idx - 350);
        const end = Math.min(text.length, h.idx + 900);
        const last = windows[windows.length - 1];
        if (last && start <= last.end) {
          last.end = Math.max(last.end, end);
          last.libs.add(h.lib);
          last.kws.add(h.kw);
        } else windows.push({ start, end, libs: new Set([h.lib]), kws: new Set([h.kw]) });
      }
    } else {
      const lineStarts = [0];
      for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
      const lineOf = (idx) => {
        let lo = 0, hi = lineStarts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (lineStarts[mid] <= idx) lo = mid;
          else hi = mid - 1;
        }
        return lo;
      };
      for (const h of hits) {
        const L = lineOf(h.idx);
        const start = Math.max(0, L - 6);
        const end = Math.min(lines.length, L + 18);
        const last = windows[windows.length - 1];
        if (last && start <= last.end) {
          last.end = Math.max(last.end, end);
          last.libs.add(h.lib);
          last.kws.add(h.kw);
        } else windows.push({ start, end, libs: new Set([h.lib]), kws: new Set([h.kw]), lines: true });
      }
    }
    for (const w of windows.slice(0, 40)) {
      const snippet = w.lines ? lines.slice(w.start, w.end).join('\n') : prettyJs(text.slice(w.start, w.end));
      out.push({
        file: c.name,
        original: c.original,
        where: w.lines ? `L${w.start + 1}-${w.end}` : `chars ${w.start}-${w.end}`,
        libs: [...w.libs],
        keywords: [...w.kws].slice(0, 8),
        code: snippet,
      });
    }
    if (out.length > 600) break;
  }
  return out;
}

export function extractShaders(code) {
  const out = [];
  const seen = new Set();
  const texts = [...code.sources.filter((s) => /\.(glsl|frag|vert|vs|fs|wgsl|[jt]sx?)$/i.test(s.path)).map((s) => ({ name: s.path, text: s.text })), ...code.files.filter((f) => f.kind === 'js').map((f) => ({ name: f.path, text: f.text }))];
  for (const { name, text } of texts) {
    if (!text) continue;
    if (/\.(glsl|frag|vert|vs|fs)$/i.test(name)) {
      if (!seen.has(text)) {
        seen.add(text);
        out.push({ file: name, type: /gl_Position/.test(text) ? 'vertex' : 'fragment', source: text });
      }
      continue;
    }
    const re = /void\s+main\s*\(\s*(void)?\s*\)/g;
    let m;
    let n = 0;
    while ((m = re.exec(text)) && n++ < 60) {
      const idx = m.index;
      let p = -1, q = -1, Q = null;
      for (let i = idx; i > Math.max(0, idx - 30000); i--) {
        const ch = text[i];
        if ((ch === '`' || ch === '"' || ch === "'") && text[i - 1] !== '\\') {
          Q = ch;
          p = i;
          break;
        }
      }
      if (p < 0) continue;
      for (let i = idx; i < Math.min(text.length, idx + 60000); i++) {
        if (text[i] === Q && text[i - 1] !== '\\') {
          q = i;
          break;
        }
      }
      if (q < 0) continue;
      let src = text.slice(p + 1, q);
      src = src.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\'/g, "'");
      if (!/(gl_|precision\s|uniform\s|varying\s|attribute\s|out\s+vec4|in\s+vec)/.test(src)) continue;
      if (seen.has(src)) continue;
      seen.add(src);
      out.push({ file: name, type: /gl_Position/.test(src) ? 'vertex' : 'fragment', source: src.trim() });
    }
  }
  return out;
}

const cleanKeyframes = (kfs) =>
  (kfs || []).map((k) => {
    const o = {};
    for (const [key, v] of Object.entries(k)) {
      if (key === 'computedOffset') continue;
      if (key === 'easing' && v === 'linear') continue;
      if (key === 'composite' && (v === 'auto' || v === 'replace')) continue;
      if (v === '' || v == null) continue;
      o[key] = v;
    }
    return o;
  });

const cleanTiming = (t) => {
  if (!t) return {};
  const o = {};
  if (t.duration !== undefined && t.duration !== 'auto') o.duration = Number(t.duration) || t.duration;
  if (t.delay) o.delay = t.delay;
  if (t.endDelay) o.endDelay = t.endDelay;
  if (t.iterations !== undefined && String(t.iterations) !== '1') o.iterations = t.iterations === 'Infinity' ? Infinity : t.iterations;
  if (t.direction && t.direction !== 'normal') o.direction = t.direction;
  if (t.easing && t.easing !== 'linear') o.easing = t.easing;
  if (t.fill && t.fill !== 'auto' && t.fill !== 'none') o.fill = t.fill;
  return o;
};

const toJsInf = (v, i) => toJs(v, i).replace(/"Infinity"/g, 'Infinity');

export function waapiCode(a) {
  const sel = a.target || 'SELECTOR';
  const kf = cleanKeyframes(a.keyframes);
  const timing = cleanTiming(a.timing);
  if (a.pseudo) timing.pseudoElement = a.pseudo;
  let timelineNote = '';
  if (a.timeline === 'view') timelineNote = `\n// timeline: ViewTimeline(${toJs(a.timelineInfo)}) — scroll-driven`;
  if (a.timeline === 'scroll') timelineNote = `\n// timeline: ScrollTimeline(${toJs(a.timelineInfo)}) — scroll-driven`;
  return `// ${a.type}${a.name ? ` "${a.name}"` : ''} · ${a.playState || ''}${timelineNote}
document.querySelector(${JSON.stringify(sel)})?.animate(${toJsInf(kf, 0)}, ${toJsInf(timing, 0)});`;
}

// Keyframes array -> @keyframes CSS
export function keyframesToCss(name, kfs) {
  const kf = cleanKeyframes(kfs);
  const n = kf.length;
  return `@keyframes ${name} {\n${kf
    .map((k, i) => {
      const off = k.offset != null ? k.offset : n > 1 ? i / (n - 1) : 0;
      const decls = Object.entries(k)
        .filter(([p]) => p !== 'offset')
        .map(([p, v]) => `${p === 'easing' ? 'animation-timing-function' : p.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}: ${v};`)
        .join(' ');
      return `  ${Math.round(off * 10000) / 100}% { ${decls} }`;
    })
    .join('\n')}\n}`;
}

const gsapCall = (method, targets, vars, extra) => {
  const t = targets?.length === 1 ? JSON.stringify(targets[0]) : toJs(targets || []);
  if (method === 'fromTo') return `gsap.fromTo(${t}, ${toJs(extra?.fromVars || {}, 0)}, ${toJs(vars, 0)}${extra?.position != null ? `, ${toJs(extra.position)}` : ''});`;
  if (method === 'timeline') return `const tl = gsap.timeline(${toJs(vars, 0)});`;
  if (method === 'create') return `ScrollTrigger.create(${toJs(vars, 0)});`;
  return `gsap.${method}(${t}, ${toJs(vars, 0)}${extra?.position != null ? `, ${toJs(extra.position)}` : ''});`;
};

function recordingToCode(rec) {
  const css = [];
  const js = [];
  const perTrack = [];
  rec.tracks.forEach((tr, i) => {
    const s = tr.samples;
    const t0 = s[0].t;
    const dur = s[s.length - 1].t - t0;
    if (dur < 40) return;
    const allKeys = [...new Set(s.flatMap((x) => Object.keys(x.props)))];
    // keep only the properties that actually change
    const keys = allKeys.filter((k) => new Set(s.map((x) => x.props[k] ?? '')).size > 1);
    if (!keys.length) return;
    const filled = [];
    const last = {};
    for (const x of s) {
      for (const k of keys) if (x.props[k] != null) last[k] = x.props[k];
      filled.push({ t: x.t, props: { ...last } });
    }
    let picked = filled;
    if (filled.length > 40) {
      picked = [];
      for (let k = 0; k < 40; k++) picked.push(filled[Math.round((k * (filled.length - 1)) / 39)]);
    }
    const kfs = picked.map((x) => ({ offset: Math.round(((x.t - t0) / dur) * 10000) / 10000, ...x.props }));
    const name = `xcr-rec-${i + 1}-${slug(tr.selector).slice(0, 24)}`;
    const cssOne = `/* ${tr.selector} — ${dur}ms, ${s.length} cambios, empieza a los ${t0}ms de la grabación */\n${keyframesToCss(name, kfs)}\n${tr.selector} { animation: ${name} ${dur}ms linear both; }`;
    css.push(cssOne);
    perTrack.push({ title: `Movimiento JS · ${tr.selector}`, subtitle: `${dur}ms · ${keys.join(', ')} · a los ${t0}ms`, code: cssOne, lang: 'css', selector: tr.selector.includes('⟶') ? null : tr.selector });
    js.push(`// ${tr.selector} — ${dur}ms (${s.length} cambios grabados, empieza a ${t0}ms)\ndocument.querySelector(${JSON.stringify(tr.selector)})?.animate(${toJs(kfs, 0)}, { duration: ${dur}, delay: ${t0}, easing: 'linear', fill: 'both' });`);
  });
  return { css: css.join('\n\n'), js: js.join('\n\n'), perTrack };
}

function rulesUsingClass(data, cls) {
  const out = [];
  const token = new RegExp(`\\.${cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
  for (const s of data.stylesheets) {
    if (!s.text) continue;
    for (const line of s.text.split('\n')) {
      if (token.test(line.split('{')[0])) {
        out.push(line);
        if (out.length >= 6) return out;
      }
    }
  }
  return out;
}

export function buildAnimationPack(data, code, recording) {
  const A = data.animations;
  const L = A.libraryData || {};
  const H = A.hooks;
  const sections = [];
  const files = [];
  const addFile = (path, text) => text && files.push({ path: `animations/${path}`, text });

  // usage counts by keyframes name
  const usage = new Map();
  for (const e of A.elements) {
    if (!e.animation) continue;
    e.animation.name.split(',').forEach((n) => {
      n = n.trim();
      const arr = usage.get(n) || [];
      arr.push(e.el);
      usage.set(n, arr);
    });
  }

  // 1. libraries
  const libs = data.libraries.filter((l) => ANIM_LIB_CATS.has(l.category));
  sections.push({
    id: 'libs',
    title: 'Librerías de animación',
    items: libs.map((l) => ({ title: l.name, subtitle: l.version && l.version !== '?' ? (/^\d/.test(l.version) ? `v${l.version}` : l.version) : '', tag: l.category })),
  });

  // 2. keyframes
  const kfSeen = new Set();
  const kfItems = [];
  for (const k of A.keyframes) {
    const key = k.cssText;
    if (kfSeen.has(key)) continue;
    kfSeen.add(key);
    const users = usage.get(k.name) || [];
    kfItems.push({ title: `@keyframes ${k.name}`, subtitle: `${k.steps} pasos · ${users.length} elementos · ${short(k.source)}`, code: prettyCss(k.cssText), lang: 'css', selector: users[0], users });
  }
  sections.push({ id: 'keyframes', title: '@keyframes', items: kfItems });
  addFile('css/keyframes.css', kfItems.map((i) => `/* ${i.subtitle} */\n${i.code}`).join('\n\n'));

  // 3. rules with animation / transition + state rules
  const ruleItems = A.animatedRules.map((r) => ({ title: r.selector, subtitle: `${r.props.join(', ')} · ${short(r.source)}`, code: prettyCss(r.cssText), lang: 'css', selector: r.selector.split(',')[0].replace(/:(hover|focus|active|focus-visible|focus-within)\b/g, '').replace(/::?[\w-]+$/, '') }));
  sections.push({ id: 'rules', title: 'Reglas con animation / transition', items: ruleItems });
  addFile('css/animated-rules.css', ruleItems.map((i) => `/* ${i.subtitle} */\n${i.code}`).join('\n\n'));
  const stateItems = A.stateRules.map((r) => ({ title: r.selector, subtitle: short(r.source), code: prettyCss(r.cssText), lang: 'css' }));
  sections.push({ id: 'states', title: 'Estados :hover / :focus / :active', items: stateItems });
  addFile('css/state-rules.css', stateItems.map((i) => i.code).join('\n\n'));

  // 4. modern CSS motion
  const modern = [
    ...A.scrollDriven.map((r) => ({ title: `Scroll-driven · ${r.selector}`, code: prettyCss(r.cssText), lang: 'css' })),
    ...A.viewTransitions.map((r) => ({ title: 'View Transitions', code: prettyCss(r.cssText), lang: 'css' })),
    ...A.properties.map((r) => ({ title: `@property ${r.name}`, code: r.cssText, lang: 'css' })),
    ...A.startingStyles.map((r) => ({ title: '@starting-style', code: prettyCss(r.cssText), lang: 'css' })),
  ];
  sections.push({ id: 'modern', title: 'Scroll-driven, View Transitions, @property', items: modern });
  addFile('css/modern-motion.css', modern.map((i) => `/* ${i.title} */\n${i.code}`).join('\n\n'));

  // 5. running animations (WAAPI)
  const runItems = A.running.map((a) => ({ title: `${a.type}${a.name ? ' · ' + a.name : ''}`, subtitle: `${a.target || ''} · ${a.playState}${a.timeline !== 'document' ? ' · ' + a.timeline + '-timeline' : ''}`, code: waapiCode(a), lang: 'js', selector: a.target }));
  sections.push({ id: 'running', title: 'Animaciones activas ahora (Web Animations)', items: runItems });
  addFile('js/running-animations.js', runItems.map((i) => i.code).join('\n\n'));

  // 6. GSAP
  const gsapItems = [];
  if (L.gsap) {
    for (const t of L.gsap.tweens) {
      const vars = { ...t.vars };
      gsapItems.push({ title: `tween → ${(t.targets || []).join(', ').slice(0, 80) || '(sin target)'}`, subtitle: `${t.duration}s${t.delay ? ` · delay ${t.delay}` : ''}${t.repeat ? ` · repeat ${t.repeat}` : ''}${t.parentIsTimeline ? ' · en timeline' : ''}`, code: gsapCall('to', t.targets, vars), lang: 'js', selector: typeof t.targets?.[0] === 'string' ? t.targets[0] : null });
    }
    for (const st of L.gsap.scrollTriggers || []) {
      const vars = { ...st.vars };
      const anim = st.animation ? `\n// animación vinculada:\n${gsapCall('to', st.animation.targets, st.animation.vars)}` : '';
      gsapItems.push({ title: `ScrollTrigger → ${st.trigger || '?'}`, subtitle: `start ${st.start}px · end ${st.end}px${st.pin ? ' · pin ' + st.pin : ''}`, code: `${gsapCall('create', null, vars)}${anim}`, lang: 'js', selector: st.trigger });
    }
  }
  for (const c of H?.gsap || []) {
    gsapItems.push({ title: `gsap.${c.method}() grabado`, subtitle: `${(c.targets || []).join(', ').slice(0, 80)} · t=${Math.round(c.t)}ms`, code: `${gsapCall(c.method, c.targets, c.vars, c)}\n/* llamado desde:\n${c.stack} */`, lang: 'js', selector: typeof c.targets?.[0] === 'string' ? c.targets[0] : null });
  }
  sections.push({ id: 'gsap', title: `GSAP${L.gsap ? ` v${L.gsap.version}` : ''}${L.gsap?.plugins?.length ? ' · ' + L.gsap.plugins.join(', ') : ''}`, items: gsapItems });
  addFile('js/gsap.js', gsapItems.length ? `// GSAP${L.gsap ? ' v' + L.gsap.version : ''} — reconstruido por XXCRA99R\n// <script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>\n// <script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/ScrollTrigger.min.js"></script>\n\n${gsapItems.map((i) => `// ${i.title} — ${i.subtitle}\n${i.code}`).join('\n\n')}` : '');

  // 7. WAAPI calls (deep mode)
  const waItems = (H?.waapi || []).map((w) => ({ title: `el.animate() → ${w.target}`, subtitle: `t=${Math.round(w.t)}ms`, code: `document.querySelector(${JSON.stringify(w.target)})?.animate(${toJsInf(w.keyframes)}, ${toJsInf(w.options)});\n/* llamado desde:\n${w.stack} */`, lang: 'js', selector: w.target }));
  const animeItems = [...(H?.anime || []).map((a) => ({ title: 'anime() grabado', subtitle: `t=${Math.round(a.t)}ms`, code: `anime(${toJs(a.params)});\n/* ${a.stack} */`, lang: 'js' }))];
  if (L.anime) animeItems.push({ title: `anime.js v${L.anime.version} · animaciones en curso`, code: toJs(L.anime.running), lang: 'js' });
  sections.push({ id: 'waapi', title: 'Llamadas JS grabadas (modo profundo)', items: [...waItems, ...animeItems] });
  addFile('js/recorded-calls.js', [...waItems, ...animeItems].map((i) => `// ${i.title}\n${i.code}`).join('\n\n'));

  // 8. Lottie
  const lot = [];
  const lotSeen = new Set();
  for (const l of [...(L.lottie || []), ...(code.lotties || [])]) {
    const key = l.url || l.path || l.name;
    if (lotSeen.has(key) && !l.animationData) continue;
    lotSeen.add(key);
    const name = slug((l.name || 'lottie').replace(/\.json$/, ''));
    if (l.animationData) addFile(`lottie/${name}.json`, JSON.stringify(l.animationData));
    lot.push({
      title: l.name || name,
      subtitle: `${l.container || ''}${l.frames ? ` · ${Math.round(l.frames)} frames @ ${l.fps}fps` : ''}${l.animationData ? ' · JSON capturado' : ''}`,
      code: `<!-- ${l.name} -->\n<div id="${name}"></div>\n<script src="https://cdn.jsdelivr.net/npm/lottie-web@5/build/player/lottie.min.js"></script>\n<script>\n  lottie.loadAnimation({ container: document.getElementById('${name}'), renderer: 'svg', loop: ${l.loop !== false}, autoplay: true, path: '${l.animationData ? `lottie/${name}.json` : l.path || l.url}' });\n</script>`,
      lang: 'html',
      download: l.animationData ? { name: `${name}.json`, text: JSON.stringify(l.animationData) } : null,
      selector: l.container,
    });
  }
  sections.push({ id: 'lottie', title: 'Lottie', items: lot });

  // 9. Library configs (Webflow IX2, Framer, Swiper, AOS, Elementor…)
  const cfg = [];
  const addCfg = (title, value, file) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    cfg.push({ title, subtitle: `${(text.length / 1024).toFixed(1)} KB`, code: text.length > 60000 ? text.slice(0, 60000) + '\n… (completo en el ZIP)' : text, lang: 'json' });
    addFile(`config/${file}`, text);
  };
  if (L.webflowIx2) addCfg('Webflow Interactions (IX2)', L.webflowIx2, 'webflow-ix2.json');
  if (L.framerAppear) addCfg('Framer appear animations', L.framerAppear, 'framer-appear.json');
  if (L.swiper) addCfg('Swiper', L.swiper, 'swiper.json');
  if (L.scrollReveal) addCfg('ScrollReveal', L.scrollReveal, 'scrollreveal.json');
  if (L.particlesJs) addCfg('particles.js', L.particlesJs, 'particles.json');
  if (L.tsParticles) addCfg('tsParticles', L.tsParticles, 'tsparticles.json');
  if (L.lenis) addCfg('Lenis (smooth scroll)', L.lenis, 'lenis.json');
  if (L.elementor) addCfg('Elementor (animaciones de entrada)', L.elementor, 'elementor.json');
  if (L.spline) addCfg('Spline scenes', L.spline, 'spline.json');
  if (A.dataAttrs.length) addCfg(`Atributos de animación (data-aos, data-scroll, …) · ${A.dataAttrs.length}`, A.dataAttrs, 'data-attributes.json');
  for (const ds of data.dataScripts || []) if (/framer|appear|motion|anim/i.test(ds.type + ds.id)) addCfg(`<script type="${ds.type}">${ds.id ? ' #' + ds.id : ''}`, ds.text, `script-${slug(ds.type + '-' + (ds.id || ''))}.json`);
  if (H?.intersection?.length) addCfg(`IntersectionObserver (${H.intersection.length})`, H.intersection, 'intersection-observers.json');
  sections.push({ id: 'config', title: 'Configuraciones de librerías', items: cfg });

  // 10. CSS-in-JS
  if (H?.cssInJs?.length) {
    const text = H.cssInJs.map((c) => c.css).join('\n');
    addFile('css/css-in-js.css', prettyCss(text));
    const kfs = H.cssInJs.filter((c) => /@keyframes/.test(c.css));
    sections.push({ id: 'cssinjs', title: 'CSS-in-JS inyectado', items: [{ title: `${H.cssInJs.length} reglas inyectadas`, subtitle: `${kfs.length} @keyframes`, code: prettyCss(text).slice(0, 60000), lang: 'css' }] });
  }

  // 11. SVG SMIL
  if (A.smil.length) {
    const items = A.smil.map((s) => ({ title: `SVG <animate> en ${s.el}`, code: s.markup, lang: 'html', selector: s.el }));
    sections.push({ id: 'smil', title: 'Animaciones SVG (SMIL)', items });
    addFile('svg/smil.html', items.map((i) => `<!-- ${i.title} -->\n${i.code}`).join('\n\n'));
  }

  // 12. Shaders
  const shaders = [...(H?.shaders || []).map((s) => ({ ...s, file: s.canvas || 'webgl' })), ...extractShaders(code)];
  const shSeen = new Set();
  const shItems = [];
  shaders.forEach((s) => {
    const key = s.source.replace(/\s+/g, ' ').trim();
    if (shSeen.has(key)) return;
    shSeen.add(key);
    const name = `${shItems.length + 1}-${s.type}.glsl`;
    addFile(`shaders/${name}`, s.source);
    shItems.push({ title: `${s.type} shader #${shItems.length + 1}`, subtitle: short(s.file), code: s.source, lang: 'glsl' });
  });
  sections.push({ id: 'shaders', title: 'Shaders WebGL (GLSL)', items: shItems });

  // 13. JS snippets
  const snippets = scanSnippets(code);
  sections.push({
    id: 'snippets',
    title: 'Código JS de animación (extractos)',
    items: snippets.map((s) => ({ title: s.libs.join(' · '), subtitle: `${short(s.file)} · ${s.where}${s.original ? ' · fuente original' : ''}`, code: s.code, lang: 'js' })),
  });
  addFile(
    'js-snippets.md',
    snippets.length
      ? `# Código JS relacionado con animaciones\n\n${snippets.map((s) => `## ${s.libs.join(' · ')}\n\`${s.file}\` · ${s.where}${s.original ? ' · fuente original (source map)' : ''}\n\nPalabras clave: ${s.keywords.map((k) => '`' + k + '`').join(', ')}\n\n\`\`\`js\n${s.code}\n\`\`\``).join('\n\n')}`
      : ''
  );

  // 14. Recording
  if (recording) {
    const rc = recordingToCode(recording);
    const recItems = [];
    if (rc.css) recItems.push({ title: `Todo el movimiento JS → CSS (${rc.perTrack.length} elementos)`, subtitle: 'estilos inline grabados → @keyframes', code: rc.css, lang: 'css' });
    if (rc.js) recItems.push({ title: 'Movimiento JS convertido a Web Animations', code: rc.js, lang: 'js' });
    recItems.push(...rc.perTrack.slice(0, 150));
    const recSeen = new Set();
    recording.animations.filter((a) => {
      const k = `${a.type}|${a.name}|${a.target}|${a.type === 'CSSTransition' ? '' : JSON.stringify(a.keyframes)}`;
      if (recSeen.has(k)) return false;
      recSeen.add(k);
      return true;
    }).forEach((a) => recItems.push({ title: `${a.type}${a.name ? ' · ' + a.name : ''}`, subtitle: `${a.target} · a los ${a.firstSeen}ms`, code: waapiCode(a), lang: 'js', selector: a.target }));
    const classes = new Map();
    recording.classChanges.forEach((c) => c.added.forEach((cl) => classes.set(cl, (classes.get(cl) || []).concat(c.target))));
    for (const [cl, targets] of [...classes].slice(0, 40)) {
      const rules = rulesUsingClass(data, cl);
      recItems.push({ title: `Clase .${cl} añadida (${targets.length}×)`, subtitle: `trigger · ${targets[0]}`, code: rules.length ? prettyCss(rules.join('\n')) : `/* ninguna regla CSS legible usa .${cl} */`, lang: 'css', selector: targets[0] });
    }
    sections.unshift({ id: 'recording', title: `Grabación (${(recording.duration / 1000).toFixed(1)}s)`, items: recItems });
    addFile('recording/recorded-motion.css', rc.css);
    addFile('recording/recorded-motion.js', rc.js);
    addFile('recording/recording.json', JSON.stringify(recording, null, 2));
    addFile(
      'recording/timeline.md',
      `# Línea de tiempo de la grabación\n\n| ms | evento | nombre | elemento |\n|---|---|---|---|\n${recording.events.map((e) => `| ${e.t} | ${e.type} | ${e.name} | \`${e.target}\` |`).join('\n')}\n\n## Cambios de clase\n\n| ms | elemento | + | − |\n|---|---|---|---|\n${recording.classChanges.map((c) => `| ${c.t} | \`${c.target}\` | ${c.added.join(' ')} | ${c.removed.join(' ')} |`).join('\n')}`
    );
  }

  // element summary + motion tokens
  addFile('animated-elements.json', JSON.stringify(A.elements, null, 2));
  addFile('motion-tokens.json', JSON.stringify(A.motionTokens, null, 2));
  addFile('README.md', animReadme(data, sections));

  const count = sections.reduce((s, x) => s + x.items.length, 0);
  return { sections: sections.filter((s) => s.items.length), files, count };
}

function short(src) {
  if (!src) return '';
  return String(src).replace(/^https?:\/\/[^/]+/, '').split('?')[0].slice(-60);
}

function animReadme(data, sections) {
  return `# Animaciones — ${data.meta.title}

Origen: ${data.meta.url}
Capturado: ${data.meta.capturedAt}
Modo profundo: ${data.meta.deepMode ? 'sí' : 'no (actívalo para grabar shaders, el.animate() y llamadas GSAP desde el inicio)'}

## Contenido
${sections.filter((s) => s.items.length).map((s) => `- **${s.title}**: ${s.items.length}`).join('\n')}

## Tokens de movimiento
Duraciones: ${data.animations.motionTokens.durations.slice(0, 10).map((d) => `${d.value} (${d.count})`).join(', ') || '—'}
Easings: ${data.animations.motionTokens.easings.slice(0, 10).map((d) => `${d.value} (${d.count})`).join(', ') || '—'}

## Carpetas
- \`css/\` — @keyframes, reglas con animation/transition, estados hover/focus, scroll-driven, CSS-in-JS
- \`js/\` — animaciones Web Animations activas, GSAP reconstruido, llamadas grabadas con su stack
- \`lottie/\` — JSON de Lottie listos para lottie-web
- \`shaders/\` — GLSL de WebGL
- \`config/\` — Webflow IX2, Framer, Swiper, AOS, Elementor, IntersectionObserver…
- \`recording/\` — movimiento grabado y convertido a @keyframes / el.animate()
- \`js-snippets.md\` — extractos del código fuente que animan cosas
`;
}
