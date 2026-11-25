// Comparar: how close a copy of a site (e.g. a clone on localhost) is to the original, page by page and width by width.
//  - pixels: full-page screenshots of both, aligned section by section (a shift above does not paint the rest red);
//    what moves on its own (videos, carousels, logo tickers) is detected and ignored
//  - what to fix: the real styles of every text, button and image, matched by their content
// Both sides are loaded one after the other in the same tab, emulating each width through the DevTools protocol.
import { ZipWriter } from './zip.js';
import { sleep } from './util.js';

export const MAX_H = 16000;
const CELL = 8;
export const heightFor = (w) => (w < 768 ? 812 : w < 1100 ? 1024 : w >= 1800 ? 1080 : 900); // same as Responsive
const slugOf = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const pct = (s) => `${(s * 100).toFixed(1)}%`;
export const tone = (s) => (s >= 0.98 ? 'ok' : s >= 0.9 ? 'mid' : 'bad');

// The pages to compare: one path per line; the copy is the base and each path is appended to it,
// except with a single page and a copy URL that has its own path (then it is used as it is).
export function planJobs(original, copy, paths) {
  const base = new URL(original);
  const list = paths.length ? paths : [base.pathname + base.search];
  const copyBase = new URL(copy);
  const single = list.length === 1 && copyBase.pathname !== '/';
  return list.map((p, i) => ({
    path: p,
    orig: new URL(p, base).href,
    copy: single ? copyBase.href : new URL(p, copyBase).href,
    slug: `${String(i + 1).padStart(2, '0')}-${slugOf(p) || 'inicio'}`,
  }));
}

// ------------------------------------------------------------------ in the page (chrome.scripting: self-contained)
// right after load: what slides sideways on its own (tickers, carousels; some stop after a scroll, e.g. Framer's)
export async function probeMotion() {
  const els = [...document.body.querySelectorAll('*')].slice(0, 8000);
  const x0 = els.map((el) => el.getBoundingClientRect().left);
  await new Promise((r) => setTimeout(r, 700));
  window.__xcrMoving = new WeakSet(els.filter((el, i) => Math.abs(el.getBoundingClientRect().left - x0[i]) > 1.5));
}

export async function settle() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const H = () => document.documentElement.scrollHeight;
  const go = (y) => scrollTo({ top: y, behavior: 'instant' });
  for (let y = 0; y < H() && y < 30000; y += Math.round(innerHeight * 0.7)) {
    go(y);
    await sleep(140);
  }
  go(H());
  await sleep(700);
  go(0);
  await sleep(500);
  const pending = [...document.images].filter((i) => !i.complete);
  const loaded = (i) => new Promise((r) => (i.addEventListener('load', r, { once: true }), i.addEventListener('error', r, { once: true })));
  await Promise.race([Promise.all(pending.map(loaded)), sleep(4000)]);
  try {
    await document.fonts.ready;
  } catch {}
}

export async function collect() {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const firstFam = (f) => f.split(',')[0].replace(/["']/g, '').trim();
  const CONTROL = 'a,button,[role=button],label,summary,input,select,textarea';
  const hasBox = (cs) => !/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(cs.backgroundColor) || parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== 'none';
  const shown = (el) => {
    const cs = getComputedStyle(el);
    return cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.05 ? null : cs;
  };
  // hidden copies (e.g. labels that roll on hover) sit outside an overflow:hidden parent
  const clipped = (el, r) => {
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let p = el.parentElement;
    for (let i = 0; p && i < 10; i++, p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/hidden|clip/.test(cs.overflowX + cs.overflowY)) {
        const pr = p.getBoundingClientRect();
        if (cx < pr.left - 1 || cx > pr.right + 1 || cy < pr.top - 1 || cy > pr.bottom + 1) return true;
      }
      if (+cs.opacity < 0.05) return true;
    }
    return false;
  };
  const box = (cs, r) => ({
    x: Math.round(r.left + scrollX),
    y: Math.round(r.top + scrollY),
    w: Math.round(r.width),
    h: Math.round(r.height),
    bg: cs.backgroundColor,
    radius: cs.borderRadius,
    border: parseFloat(cs.borderTopWidth) ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}` : 'none',
    shadow: cs.boxShadow,
    pad: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' '),
    opacity: cs.opacity,
    transition: cs.transitionDuration.split(',').some((d) => parseFloat(d) > 0) ? `${cs.transitionProperty} ${cs.transitionDuration} ${cs.transitionTimingFunction}` : 'none',
  });
  const out = [];
  const els = []; // the element whose box was measured, to measure it again
  const seen = new Set();
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n && out.length < 3000; n = tw.nextNode()) {
    if (!n.textContent.trim()) continue;
    const el = n.parentElement;
    if (!el || el.closest('script,style,noscript,template,svg')) continue;
    // the text block: climb out of inline wrappers (words split into spans for animation)
    let t = el;
    while (t.parentElement && t.parentElement !== document.body && !t.matches(CONTROL)) {
      const cs = getComputedStyle(t);
      if (!/^(inline|contents)/.test(cs.display) || hasBox(cs)) break;
      t = t.parentElement;
    }
    if (seen.has(t)) continue;
    seen.add(t);
    const cs = shown(t);
    const fcs = shown(el);
    if (!cs || !fcs) continue;
    const r = t.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || clipped(t, r)) continue;
    const text = norm(t.innerText);
    if (!text) continue;
    // a button or link whose label is this text: compare the control's box (background, radius, padding, hover transition)
    const c = t.closest('a,button,[role=button]');
    const ctrl = c && norm(c.innerText) === text ? c : null;
    out.push({
      kind: ctrl ? 'control' : 'text',
      tag: ctrl ? ctrl.localName : t.localName,
      text: text.slice(0, 160),
      font: firstFam(fcs.fontFamily),
      size: fcs.fontSize,
      weight: fcs.fontWeight,
      lh: fcs.lineHeight,
      ls: fcs.letterSpacing,
      color: fcs.color,
      tt: fcs.textTransform,
      style: fcs.fontStyle,
      align: cs.textAlign,
      ...box(ctrl ? getComputedStyle(ctrl) : cs, ctrl ? ctrl.getBoundingClientRect() : r),
    });
    els.push(ctrl || t);
  }
  for (const el of document.querySelectorAll('img,video,svg,canvas,iframe')) {
    if (out.length > 4000) break;
    if (el.localName === 'svg' && el.parentElement?.closest('svg')) continue;
    const cs = shown(el);
    if (!cs) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || clipped(el, r)) continue;
    let src = el.currentSrc || el.getAttribute('src') || el.getAttribute('poster') || '';
    const inner = /[?&]url=([^&]+)/.exec(src); // /_next/image?url=…
    if (inner) src = decodeURIComponent(inner[1]);
    const file = decodeURIComponent(src.split(/[?#]/)[0].split('/').pop() || '');
    const name = el.localName === 'svg' ? el.getAttribute('aria-label') || `svg ${el.getAttribute('viewBox') || ''}` : el.getAttribute('alt') || el.getAttribute('title') || file || el.localName;
    out.push({ kind: 'media', tag: el.localName, text: norm(name).slice(0, 120), file, fit: cs.objectFit, ...box(cs, r) });
    els.push(el);
  }
  // marquees, tickers and carousels move on their own: their position is not a difference
  await new Promise((r) => setTimeout(r, 900));
  const before = window.__xcrMoving;
  els.forEach((el, i) => {
    const r = el.getBoundingClientRect();
    if (before?.has(el) || Math.abs(r.left + scrollX - out[i].x) > 1.5 || Math.abs(r.top + scrollY - out[i].y) > 1.5) out[i].moving = true;
  });
  return { items: out, scrollHeight: document.documentElement.scrollHeight };
}

export function freeze() {
  const st = document.createElement('style');
  st.textContent = '*,*::before,*::after{transition:none!important;caret-color:transparent!important}html{scroll-behavior:auto!important}::-webkit-scrollbar{display:none}';
  document.head.append(st);
  for (const a of document.getAnimations()) {
    try {
      if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish();
      else {
        a.pause();
        a.currentTime = 0;
      }
    } catch {}
  }
  document.querySelectorAll('video').forEach((v) => {
    try {
      v.pause();
      v.currentTime = 0;
    } catch {}
  });
}

// ------------------------------------------------------------------ matching and style differences
function dice(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = (s) => {
    const m = new Map();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) || 0) + 1);
    return m;
  };
  const A = grams(a);
  const B = grams(b);
  let hit = 0;
  for (const [g, n] of A) hit += Math.min(n, B.get(g) || 0);
  return (2 * hit) / (a.length - 1 + b.length - 1);
}

export function match(A, B) {
  const key = (e) => `${e.kind === 'media' ? 'm' : 't'}|${e.text.toLowerCase()}`;
  const byPos = (a, b) => a.y - b.y || a.x - b.x;
  const group = (L) => {
    const m = new Map();
    for (const e of [...L].sort(byPos)) (m.get(key(e)) || m.set(key(e), []).get(key(e))).push(e);
    return m;
  };
  const gA = group(A);
  const gB = group(B);
  const pairs = [];
  let unA = [];
  let unB = [];
  for (const [k, la] of gA) {
    const lb = gB.get(k) || [];
    la.forEach((a, i) => (lb[i] ? pairs.push({ a, b: lb[i], how: 'texto' }) : unA.push(a)));
    unB.push(...lb.slice(la.length));
  }
  for (const [k, lb] of gB) if (!gA.has(k)) unB.push(...lb);
  // similar text (a word changed)
  const used = new Set();
  const candB = unB.filter((e) => e.kind !== 'media' && e.text.length >= 4).slice(0, 800);
  for (const a of unA.filter((e) => e.kind !== 'media' && e.text.length >= 4).slice(0, 400)) {
    let best = null;
    let score = 0.74;
    for (const b of candB) {
      if (used.has(b) || b.text.length < a.text.length * 0.6 || b.text.length > a.text.length * 1.6) continue;
      const s = dice(a.text.toLowerCase(), b.text.toLowerCase());
      if (s > score) [best, score] = [b, s];
    }
    if (best) {
      used.add(best);
      pairs.push({ a, b: best, how: 'parecido' });
    }
  }
  const pairedA = new Set(pairs.map((p) => p.a));
  unA = unA.filter((e) => !pairedA.has(e));
  unB = unB.filter((e) => !used.has(e));
  // images with other names: same order and shape
  const mA = unA.filter((e) => e.kind === 'media').sort(byPos);
  const mB = unB.filter((e) => e.kind === 'media').sort(byPos);
  let j = 0;
  for (const a of mA) {
    for (let k = j; k < mB.length; k++) {
      const b = mB[k];
      if (Math.abs(a.w / a.h - b.w / b.h) <= 0.1 * (a.w / a.h)) {
        pairs.push({ a, b, how: 'orden' });
        j = k + 1;
        break;
      }
    }
  }
  const pa = new Set(pairs.map((p) => p.a));
  const pb = new Set(pairs.map((p) => p.b));
  return { pairs: pairs.sort((x, y) => byPos(x.a, y.a)), missing: A.filter((e) => !pa.has(e)).sort(byPos), extra: B.filter((e) => !pb.has(e)).sort(byPos) };
}

const nums = (s) => (String(s).match(/-?[\d.]+/g) || []).map(Number);
const rgb = (c) => (/^rgba?\(/.test(c) ? nums(c) : null);
function colorFar(a, b) {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return a !== b;
  const ax = x[3] ?? 1;
  const ay = y[3] ?? 1;
  return Math.max(Math.abs(x[0] - y[0]), Math.abs(x[1] - y[1]), Math.abs(x[2] - y[2])) * Math.max(ax, ay) > 8 || Math.abs(ax - ay) > 0.06;
}
const numsFar = (a, b, tol) => {
  const x = nums(a);
  const y = nums(b);
  return x.length !== y.length || x.some((v, i) => Math.abs(v - y[i]) >= tol);
};
const pxFar = (a, b, tol) => {
  const x = parseFloat(a);
  const y = parseFloat(b);
  return Number.isNaN(x) || Number.isNaN(y) ? a !== b && !(/normal/.test(a) && y === 0) && !(/normal/.test(b) && x === 0) : Math.abs(x - y) >= tol;
};
const LABEL = { font: 'tipografía', size: 'tamaño de letra', weight: 'grosor', lh: 'interlineado', ls: 'espaciado entre letras', color: 'color del texto', tt: 'mayúsculas/minúsculas', style: 'cursiva', align: 'alineación', w: 'ancho', h: 'alto', x: 'posición horizontal', gap: 'distancia vertical con el elemento anterior', bg: 'fondo', radius: 'radio de las esquinas', border: 'borde', shadow: 'sombra', pad: 'padding', opacity: 'opacidad', transition: 'transición (hover)', fit: 'object-fit', text: 'texto' };

function styleDiffs(a, b) {
  const d = [];
  const add = (k, va = a[k], vb = b[k]) => d.push({ prop: LABEL[k], a: va, b: vb });
  if (a.text !== b.text) add('text');
  if (a.kind !== 'media') {
    if (a.font.toLowerCase() !== b.font.toLowerCase()) add('font');
    if (pxFar(a.size, b.size, 0.5)) add('size');
    if (a.weight !== b.weight) add('weight');
    if (pxFar(a.lh, b.lh, 1)) add('lh');
    if (pxFar(a.ls, b.ls, 0.2)) add('ls');
    if (colorFar(a.color, b.color)) add('color');
    if (a.tt !== b.tt) add('tt');
    if (a.style !== b.style) add('style');
    if (a.align !== b.align && a.h > 1.6 * parseFloat(a.lh || a.size)) add('align');
  } else if (a.fit !== b.fit) add('fit');
  if (Math.abs(a.w - b.w) >= Math.max(4, a.w * 0.02)) add('w', `${a.w}px`, `${b.w}px`);
  if (Math.abs(a.h - b.h) >= Math.max(4, a.h * 0.02)) add('h', `${a.h}px`, `${b.h}px`);
  if (Math.abs(a.x - b.x) >= 4 && !a.moving && !b.moving) add('x', `${a.x}px`, `${b.x}px`);
  if (colorFar(a.bg, b.bg)) add('bg');
  if (numsFar(a.radius, b.radius, 1)) add('radius');
  if (a.border !== b.border && (a.border === 'none' || b.border === 'none' || numsFar(a.border, b.border, 1) || colorFar(a.border.replace(/^[\d.]+px \w+ /, ''), b.border.replace(/^[\d.]+px \w+ /, '')))) add('border');
  if (a.shadow !== b.shadow && (a.shadow === 'none' || b.shadow === 'none' || numsFar(a.shadow, b.shadow, 1))) add('shadow');
  if (numsFar(a.pad, b.pad, 2)) add('pad');
  if (Math.abs(+a.opacity - +b.opacity) >= 0.05) add('opacity');
  if ((a.transition === 'none') !== (b.transition === 'none') || (a.transition !== 'none' && numsFar(a.transition, b.transition, 0.05))) add('transition');
  return d;
}

// vertical spacing: compared with the previous matched element, so only the element where a shift starts is flagged
function gapDiffs(pairs) {
  const out = new Map();
  let prev = null;
  for (const p of pairs) {
    if (p.a.moving || p.b.moving) continue;
    if (prev && p.b.y >= prev.b.y - 2) {
      const dA = p.a.y - prev.a.y;
      const dB = p.b.y - prev.b.y;
      if (Math.abs(dA - dB) >= 4) out.set(p, { prop: LABEL.gap, a: `${dA}px`, b: `${dB}px`, ref: prev.a.text });
    }
    prev = p;
  }
  return out;
}

// anchors to align the screenshots section by section: matched texts in the same order on both pages
function bands(pairs, hA, hB) {
  const c = pairs.filter((p) => p.a.kind !== 'media' && p.how === 'texto' && !p.a.moving && !p.b.moving && p.a.y < hA && p.b.y < hB).sort((x, y) => x.a.y - y.a.y);
  // longest chain increasing in both pages
  const len = c.map(() => 1);
  const prev = c.map(() => -1);
  for (let i = 0; i < c.length; i++)
    for (let j = Math.max(0, i - 400); j < i; j++)
      if (c[j].b.y < c[i].b.y && c[j].a.y < c[i].a.y && len[j] + 1 > len[i]) {
        len[i] = len[j] + 1;
        prev[i] = j;
      }
  let k = len.indexOf(Math.max(0, ...len));
  const chain = [];
  while (k >= 0) {
    chain.unshift(c[k]);
    k = prev[k];
  }
  const cuts = [[0, 0]];
  for (const p of chain) {
    const [la, lb] = cuts[cuts.length - 1];
    if (p.a.y - la >= 120 && p.b.y - lb >= 120) cuts.push([p.a.y, p.b.y]);
  }
  return cuts.map(([a0, b0], i) => ({ a0, b0, a1: cuts[i + 1]?.[0] ?? hA, b1: cuts[i + 1]?.[1] ?? hB }));
}

// ------------------------------------------------------------------ pixels (OffscreenCanvas, in the panel)
const THR = 10;
async function decode(blob) {
  const bm = await createImageBitmap(blob);
  const c = new OffscreenCanvas(bm.width, bm.height);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bm, 0, 0);
  return { w: bm.width, h: bm.height, d: x.getImageData(0, 0, bm.width, bm.height).data, bm };
}
// mean difference of one 8px cell between two images (rows from py in P and qy in Q)
function cellDiff(P, py, Q, qy, cx, rows, W) {
  let s = 0;
  let n = 0;
  const x1 = Math.min(W, cx + CELL);
  for (let y = 0; y < rows; y++) {
    let i = ((py + y) * P.w + cx) * 4;
    let j = ((qy + y) * Q.w + cx) * 4;
    for (let x = cx; x < x1; x++, i += 4, j += 4) {
      s += Math.abs(P.d[i] - Q.d[j]) + Math.abs(P.d[i + 1] - Q.d[j + 1]) + Math.abs(P.d[i + 2] - Q.d[j + 2]);
      n++;
    }
  }
  return n ? s / n / 3 : 0;
}
// cells that change between two screenshots of the same page (video, carousel…): one bit per cell
async function movingMask(blob1, blob2) {
  const [P, Q] = await Promise.all([decode(blob1), decode(blob2)]);
  const cols = Math.ceil(P.w / CELL);
  const rows = Math.ceil(Math.min(P.h, Q.h) / CELL);
  const m = new Uint8Array(cols * Math.ceil(P.h / CELL));
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) if (cellDiff(P, r * CELL, Q, r * CELL, c * CELL, Math.min(CELL, P.h - r * CELL, Q.h - r * CELL), Math.min(P.w, Q.w)) > THR) m[r * cols + c] = 1;
  P.bm.close();
  Q.bm.close();
  return { m, cols };
}

async function pixelDiff({ a, a2, b, b2, bands: bs }) {
  const mA = await movingMask(a, a2);
  const mB = await movingMask(b, b2);
  const [A, B] = await Promise.all([decode(a), decode(b)]);
  const W = Math.min(A.w, B.w);
  const cols = Math.ceil(W / CELL);
  const moving = (M, y, cx) => M.m[Math.floor(y / CELL) * M.cols + Math.floor(cx / CELL)] === 1;
  const out = new OffscreenCanvas(A.w, A.h);
  const g = out.getContext('2d');
  g.drawImage(A.bm, 0, 0);
  g.fillStyle = 'rgba(7,8,10,0.62)';
  g.fillRect(0, 0, A.w, A.h);
  const al = new OffscreenCanvas(A.w, A.h);
  const ga = al.getContext('2d');
  ga.fillStyle = '#2a2c2e';
  ga.fillRect(0, 0, A.w, A.h);
  let diff = 0;
  let total = 0;
  let ignored = 0;
  const rowDiff = new Float32Array(Math.ceil(A.h / CELL));
  const bandInfo = [];
  for (const bd of bs) {
    const hA = bd.a1 - bd.a0;
    const hB = bd.b1 - bd.b0;
    const common = Math.max(0, Math.min(hA, hB, A.h - bd.a0, B.h - bd.b0));
    if (common > 0) ga.drawImage(B.bm, 0, bd.b0, W, common, 0, bd.a0, W, common);
    for (let r = 0; r * CELL < hA && bd.a0 + r * CELL < A.h; r++) {
      const ya = bd.a0 + r * CELL;
      const yb = bd.b0 + r * CELL;
      const rows = Math.min(CELL, A.h - ya, bd.a1 - ya);
      const inB = r * CELL < common;
      let rd = 0;
      for (let cx = 0; cx < W; cx += CELL) {
        if (inB) {
          if (moving(mA, ya, cx) || moving(mB, yb, cx)) {
            ignored++;
            g.fillStyle = 'rgba(56,189,248,0.28)';
            g.fillRect(cx, ya, CELL, rows);
            continue;
          }
          total++;
          if (cellDiff(A, ya, B, yb, cx, Math.min(rows, B.h - yb), W) > THR) {
            diff++;
            rd++;
            g.fillStyle = 'rgba(255,61,71,0.78)';
            g.fillRect(cx, ya, CELL, rows);
          }
        } else {
          total++;
          diff++;
          rd++;
          g.fillStyle = 'rgba(255,61,71,0.5)';
          g.fillRect(cx, ya, CELL, rows);
        }
      }
      rowDiff[Math.floor(ya / CELL)] = rd / cols;
    }
    const extra = Math.max(0, hB - hA);
    if (extra) {
      const cells = Math.ceil(extra / CELL) * cols;
      total += cells;
      diff += cells;
    }
    bandInfo.push({ ...bd, extra, missing: Math.max(0, hA - hB) });
  }
  // section borders
  g.strokeStyle = 'rgba(56,189,248,0.7)';
  g.setLineDash([6, 6]);
  for (const bd of bs.slice(1)) {
    g.beginPath();
    g.moveTo(0, bd.a0 + 0.5);
    g.lineTo(A.w, bd.a0 + 0.5);
    g.stroke();
  }
  // zones that differ (rows with ≥ 4% of their cells different), merged
  const zones = [];
  for (let i = 0; i < rowDiff.length; i++) {
    if (rowDiff[i] < 0.04) continue;
    const y = i * CELL;
    const last = zones[zones.length - 1];
    if (last && y - last.y1 <= 3 * CELL) last.y1 = y + CELL;
    else zones.push({ y0: y, y1: y + CELL });
  }
  A.bm.close();
  B.bm.close();
  return {
    score: total ? (total - diff) / total : 1,
    ignored,
    bands: bandInfo,
    zones: zones.filter((z) => z.y1 - z.y0 >= 2 * CELL),
    diffImg: await out.convertToBlob({ type: 'image/jpeg', quality: 0.8 }),
    alignedImg: await al.convertToBlob({ type: 'image/jpeg', quality: 0.8 }),
  };
}

// ------------------------------------------------------------------ one side, one width, in the work tab
const b64Blob = (b64) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' });

async function shoot({ tabId, send, navigate }, url, width) {
  const height = heightFor(width);
  const mobile = width < 768;
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile, screenWidth: width, screenHeight: height });
  await send('Emulation.setTouchEmulationEnabled', mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await navigate(url);
  await sleep(1200);
  const run = async (func) => (await chrome.scripting.executeScript({ target: { tabId }, func }))[0]?.result;
  await run(probeMotion);
  await run(settle);
  const snap = await run(collect);
  if (!snap) throw new Error(`No se pudo leer ${url}`);
  await run(freeze);
  await sleep(300);
  const h = Math.min(snap.scrollHeight, MAX_H);
  const shot = async () => b64Blob((await send('Page.captureScreenshot', { format: 'jpeg', quality: 90, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: h, scale: 1 } })).data);
  const s1 = await shot();
  await sleep(700);
  const s2 = await shot();
  return { ...snap, shot: s1, shot2: s2 };
}

async function compareOne(ctx, job, width, step) {
  step('original');
  const A = await shoot(ctx, job.orig, width);
  step('copia');
  const B = await shoot(ctx, job.copy, width);
  step('comparando');
  const m = match(A.items, B.items);
  const gaps = gapDiffs(m.pairs);
  const hA = Math.min(A.scrollHeight, MAX_H);
  const hB = Math.min(B.scrollHeight, MAX_H);
  const px = await pixelDiff({ a: A.shot, a2: A.shot2, b: B.shot, b2: B.shot2, bands: bands(m.pairs, hA, hB) });
  const elements = m.pairs
    .map((pr) => {
      const d = styleDiffs(pr.a, pr.b);
      if (gaps.has(pr)) d.push(gaps.get(pr));
      return d.length ? { kind: pr.a.kind, tag: pr.a.tag, text: pr.a.text, textCopy: pr.b.text, y: pr.a.y, how: pr.how, diffs: d } : null;
    })
    .filter(Boolean);
  const near = (y) => m.pairs.find((pr) => pr.a.y >= y - 40)?.a.text || '';
  const base = `${job.slug}-${width}`;
  const short = (e) => ({ kind: e.kind, tag: e.tag, text: e.text, y: e.y });
  return {
    result: {
      score: px.score,
      heights: { original: A.scrollHeight, copia: B.scrollHeight },
      sections: px.bands.length,
      sectionsOff: px.bands.filter((b) => b.extra >= 8 || b.missing >= 8).map((b) => ({ y: b.a0, near: near(b.a0), extra: b.extra, missing: b.missing })),
      zones: px.zones.map((z) => ({ ...z, near: near(z.y0) })),
      ignored: px.ignored,
      matched: m.pairs.length,
      elements,
      missing: m.missing.map(short),
      extra: m.extra.map(short),
      img: { original: `img/${base}-original.jpg`, copia: `img/${base}-copia.jpg`, diff: `img/${base}-diff.jpg`, aligned: `img/${base}-copia-alineada.jpg` },
    },
    images: { [`img/${base}-original.jpg`]: A.shot, [`img/${base}-copia.jpg`]: B.shot, [`img/${base}-diff.jpg`]: px.diffImg, [`img/${base}-copia-alineada.jpg`]: px.alignedImg },
  };
}

// Runs the whole comparison in tab `tabId` (a work tab the caller opened and closes).
// progress(i, total, job, width, phase) · cancelled() → true to stop after the current step
export async function runCompare({ tabId, original, copy, jobs, widths, navigate, progress = () => {}, cancelled = () => false }) {
  const target = { tabId };
  const send = (method, params = {}) => chrome.debugger.sendCommand(target, method, params);
  const run = { id: crypto.randomUUID(), date: new Date().toISOString(), original, copy, widths, pages: jobs.map((j) => j.path), results: [] };
  const images = {};
  const total = jobs.length * widths.length;
  await chrome.debugger.attach(target, '1.3');
  try {
    await send('Page.enable');
    let i = 0;
    for (const job of jobs)
      for (const width of widths) {
        const r = { path: job.path, slug: job.slug, width, orig: job.orig, copy: job.copy };
        if (cancelled()) {
          r.error = 'Detenido';
          run.results.push(r);
          continue;
        }
        i++;
        try {
          const one = await compareOne({ tabId, send, navigate }, job, width, (phase) => progress(i, total, job, width, phase));
          Object.assign(r, one.result);
          Object.assign(images, one.images);
        } catch (e) {
          r.error = String(e.message || e).split('\n')[0];
        }
        run.results.push(r);
        progress(i, total, job, width, 'hecho', r);
      }
  } finally {
    try {
      await send('Emulation.clearDeviceMetricsOverride');
      await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    } catch {}
    await chrome.debugger.detach(target).catch(() => {});
  }
  const ok = run.results.filter((r) => !r.error);
  run.avg = ok.length ? ok.reduce((s, r) => s + r.score, 0) / ok.length : 0;
  run.cancelled = cancelled();
  return { run, images };
}

// ------------------------------------------------------------------ outputs
const fmtDiff = (d) => `${d.prop}: ${d.a} → ${d.b}${d.ref ? ` (respecto a «${d.ref.slice(0, 40)}»)` : ''}`;

export function diffMarkdown(run) {
  const ok = run.results.filter((r) => !r.error);
  const md = [
    '# Diferencias entre la copia y el original',
    '',
    `- Original: ${run.original}`,
    `- Copia: ${run.copy}`,
    `- Parecido visual medio: **${pct(run.avg)}** (${ok.length} comparaciones)`,
    '',
    'Cada línea es «propiedad: original → copia». Los elementos se emparejan por su texto (las imágenes por su alt, su archivo o su orden) y van de arriba abajo.',
    '',
  ];
  for (const r of run.results) {
    md.push(`## ${r.path} · ${r.width}px${r.error ? '' : ` — ${pct(r.score)}`}`, '');
    if (r.error) {
      md.push(`No se pudo comparar: ${r.error}`, '');
      continue;
    }
    md.push(`Altura de la página: ${r.heights.original}px → ${r.heights.copia}px`, '');
    if (r.sectionsOff.length) {
      md.push('### Secciones con otra altura');
      for (const s of r.sectionsOff) md.push(`- desde y=${s.y}${s.near ? ` («${s.near.slice(0, 50)}»)` : ''}: ${s.extra ? `la copia tiene ${s.extra}px de más` : `a la copia le faltan ${s.missing}px`}`);
      md.push('');
    }
    if (r.elements.length) {
      md.push('### Estilos distintos');
      for (const e of r.elements.slice(0, 150)) {
        md.push(`- **${e.tag}** «${e.text.slice(0, 70)}» (y=${e.y})${e.how !== 'texto' ? ` — emparejado por ${e.how}${e.textCopy !== e.text ? ` con «${e.textCopy.slice(0, 50)}»` : ''}` : ''}`);
        for (const d of e.diffs) md.push(`  - ${fmtDiff(d)}`);
      }
      if (r.elements.length > 150) md.push(`- … y ${r.elements.length - 150} más (resultado.json)`);
      md.push('');
    }
    const lst = (title, arr) => {
      if (!arr.length) return;
      md.push(`### ${title}`);
      for (const e of arr.slice(0, 60)) md.push(`- ${e.kind === 'media' ? 'imagen' : e.tag} «${e.text.slice(0, 80)}» (y=${e.y})`);
      md.push('');
    };
    lst('Faltan en la copia', r.missing);
    lst('Sobran en la copia', r.extra);
    if (r.zones.length) {
      md.push('### Zonas que se ven distintas');
      for (const z of r.zones.slice(0, 30)) md.push(`- y=${z.y0}–${z.y1}${z.near ? ` (cerca de «${z.near.slice(0, 50)}»)` : ''}`);
      md.push('');
    }
  }
  return md.join('\n');
}

export const REPORT_CSS = `:root{--red:#ff3d47;--sky:#38bdf8;--bg:#07080a;--card:#121212;--line:#242728;--ink:#f4f4f6;--body:#cdcdcd;--mute:#9c9c9d;--ok:#59d499;--mid:#ffc533;color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--body);font:14px/1.5 Inter,system-ui,sans-serif}
main{max-width:1200px;margin:0 auto;padding:32px 20px 80px}h1{color:var(--ink);font-size:28px;margin:0 0 4px}h2{color:var(--ink);font-size:18px;margin:0 0 4px;display:flex;align-items:center;gap:10px}h3{color:var(--ink);font-size:13px;margin:18px 0 6px}
.meta{color:var(--mute);font-size:12.5px}code{font:12px ui-monospace,Menlo,monospace;color:var(--ink);background:#1a1b1c;padding:1px 5px;border-radius:4px}a{color:var(--sky)}
.big{font-size:48px;font-weight:700;color:var(--ink);margin:18px 0 0;font-variant-numeric:tabular-nums}
.scores{border-collapse:collapse;width:100%;margin:20px 0 40px;font-variant-numeric:tabular-nums}.scores th,.scores td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}.scores th{color:var(--mute);font-weight:500;font-size:12px}
.scores td a{font-weight:600;text-decoration:none}.scores td i{display:block;font-style:normal;color:var(--mute);font-size:11px}
.ok a,.pill.ok{color:var(--ok)}.mid a,.pill.mid{color:var(--mid)}.bad a,.pill.bad,.bad{color:var(--red)}.na{color:var(--mute)}
.pill{font-size:13px;border:1px solid currentColor;border-radius:999px;padding:1px 9px}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;margin:0 0 22px;scroll-margin-top:12px}
.seg{display:inline-flex;gap:2px;background:#0d0d0d;border:1px solid var(--line);border-radius:9px;padding:2px;margin:10px 0}.seg button{all:unset;cursor:pointer;padding:5px 12px;border-radius:7px;font-size:12.5px;color:var(--mute)}.seg button.on{background:#1d1f20;color:var(--ink)}
.v{display:none;max-height:720px;overflow:auto;border:1px solid var(--line);border-radius:10px;background:#000}.views[data-view=diff] .v-diff,.views[data-view=slider] .v-slider,.views[data-view=side] .v-side{display:block}
.v img{display:block;max-width:100%;height:auto;margin:0 auto}.side{display:grid;grid-template-columns:1fr 1fr;gap:2px}.side figure{margin:0}.side figcaption{position:sticky;top:0;background:#000c;color:var(--mute);font-size:12px;padding:4px 8px}
.sl{position:relative;width:fit-content;max-width:100%;margin:0 auto}.sl-top{position:absolute;inset:0;overflow:hidden;clip-path:inset(0 50% 0 0)}.sl-top img{width:100%}.sl input{position:sticky;bottom:8px;left:0;width:100%;accent-color:var(--red)}.v-slider .meta{padding:4px 8px;margin:0}
.cols{display:grid;grid-template-columns:3fr 2fr;gap:24px}@media (max-width:800px){.cols{grid-template-columns:1fr}}
ul{margin:0;padding-left:18px}li{margin:3px 0}li ul{margin-top:2px}.n{color:var(--mute);font-weight:400}.err{color:var(--red)}`;

// the report's markup; img(name) gives the URL of each image (relative path in the ZIP, blob URL in the extension)
export function reportBody(run, img) {
  const widthsAll = [...new Set(run.results.map((r) => r.width))].sort((a, b) => a - b);
  const pagePaths = [...new Set(run.results.map((r) => r.path))];
  const table = `<table class="scores"><thead><tr><th>página</th>${widthsAll.map((w) => `<th>${w}px</th>`).join('')}</tr></thead><tbody>${pagePaths
    .map(
      (pp) =>
        `<tr><td><code>${esc(pp)}</code></td>${widthsAll
          .map((w) => {
            const r = run.results.find((x) => x.path === pp && x.width === w);
            if (!r) return '<td class="na">—</td>';
            if (r.error) return `<td class="bad" title="${esc(r.error)}">error</td>`;
            return `<td class="${tone(r.score)}"><a href="#${r.slug}-${w}">${pct(r.score)}</a><i>${r.elements.length} estilos · ${r.missing.length + r.extra.length} ±</i></td>`;
          })
          .join('')}</tr>`
    )
    .join('')}</tbody></table>`;
  const list = (arr, f) => (arr.length ? `<ul>${arr.slice(0, 80).map(f).join('')}</ul>${arr.length > 80 ? `<p class="meta">… y ${arr.length - 80} más</p>` : ''}` : '<p class="meta">Nada.</p>');
  const detail = run.results
    .map((r) => {
      if (r.error) return `<section id="${r.slug}-${r.width}"><h2>${esc(r.path)} · ${r.width}px</h2><p class="err">${esc(r.error)}</p></section>`;
      return `<section id="${r.slug}-${r.width}">
  <h2>${esc(r.path)} · ${r.width}px <span class="pill ${tone(r.score)}">${pct(r.score)}</span></h2>
  <p class="meta">altura ${r.heights.original}px → ${r.heights.copia}px · ${r.sections} secciones alineadas · ${r.matched} elementos emparejados${r.ignored ? ` · ${r.ignored} celdas en movimiento ignoradas (azul)` : ''}</p>
  <div class="views" data-view="diff">
    <div class="seg"><button data-v="diff" class="on">Diferencias</button><button data-v="slider">Cortinilla</button><button data-v="side">Lado a lado</button></div>
    <div class="v v-diff"><img src="${img(r.img.diff)}" alt="diferencias"></div>
    <div class="v v-slider"><div class="sl"><img src="${img(r.img.original)}" alt="original"><div class="sl-top"><img src="${img(r.img.aligned)}" alt="copia alineada"></div><input type="range" min="0" max="100" value="50" aria-label="cortinilla"></div><p class="meta">Izquierda: copia (alineada por secciones) · derecha: original</p></div>
    <div class="v v-side"><div class="side"><figure><figcaption>Original</figcaption><img src="${img(r.img.original)}" alt=""></figure><figure><figcaption>Copia</figcaption><img src="${img(r.img.copia)}" alt=""></figure></div></div>
  </div>
  <div class="cols">
    <div><h3>Estilos distintos <span class="n">${r.elements.length}</span></h3>${list(r.elements, (e) => `<li><b>${esc(e.tag)}</b> «${esc(e.text.slice(0, 70))}» <span class="meta">y=${e.y}${e.how !== 'texto' ? ` · por ${e.how}` : ''}</span><ul>${e.diffs.map((d) => `<li>${esc(d.prop)}: <code>${esc(d.a)}</code> → <code>${esc(d.b)}</code>${d.ref ? ` <span class="meta">respecto a «${esc(d.ref.slice(0, 30))}»</span>` : ''}</li>`).join('')}</ul></li>`)}</div>
    <div><h3>Faltan en la copia <span class="n">${r.missing.length}</span></h3>${list(r.missing, (e) => `<li>${e.kind === 'media' ? 'imagen' : esc(e.tag)} «${esc(e.text.slice(0, 70))}» <span class="meta">y=${e.y}</span></li>`)}
    <h3>Sobran en la copia <span class="n">${r.extra.length}</span></h3>${list(r.extra, (e) => `<li>${e.kind === 'media' ? 'imagen' : esc(e.tag)} «${esc(e.text.slice(0, 70))}» <span class="meta">y=${e.y}</span></li>`)}</div>
  </div>
</section>`;
    })
    .join('\n');
  return `<main>
<h1>Copia frente a original</h1>
<p class="meta">Original: ${esc(run.original)} · Copia: ${esc(run.copy)} · ${esc(new Date(run.date).toLocaleString('es'))}</p>
<p class="big">${pct(run.avg)}</p><p class="meta">parecido visual medio · rojo = distinto, azul = se mueve solo (ignorado), líneas azules = cortes de sección. La lista para corregir: DIFERENCIAS.md en el ZIP, o «Copiar cambios» en la pestaña Comparar.</p>
${table}
${detail}
</main>`;
}

// view switch and slider of the report (report.html in the extension; inlined in the ZIP's index.html)
export function wireReport(doc) {
  doc.querySelectorAll('.views').forEach((v) =>
    v.querySelectorAll('.seg button').forEach(
      (b) =>
        (b.onclick = () => {
          v.dataset.view = b.dataset.v;
          v.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
        })
    )
  );
  doc.querySelectorAll('.sl input').forEach((i) => (i.oninput = () => (i.parentElement.querySelector('.sl-top').style.clipPath = `inset(0 ${100 - i.value}% 0 0)`)));
}

export function compareZip(run, images) {
  const zip = new ZipWriter();
  const dir = `comparacion-${slugOf(new URL(run.original).host)}`;
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Comparación · ${esc(new URL(run.original).host)}</title><style>${REPORT_CSS}</style></head><body>${reportBody(run, (n) => n)}<script>(${wireReport.toString()})(document)</script></body></html>`;
  zip.add(`${dir}/index.html`, html);
  zip.add(`${dir}/DIFERENCIAS.md`, diffMarkdown(run));
  zip.add(`${dir}/resultado.json`, JSON.stringify(run, null, 1));
  return Promise.all(Object.entries(images).map(async ([name, blob]) => zip.add(`${dir}/${name}`, new Uint8Array(await blob.arrayBuffer())))).then(() => zip.toBlob());
}
