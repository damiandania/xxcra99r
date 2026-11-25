// Design system generator: palette roles, 11-step OKLCH scales, type scale, radius/shadow/motion
// tokens, and exports (CSS variables, Tailwind v4, shadcn/ui, DTCG JSON, SCSS, DESIGN.md).

// ---- color math (sRGB <-> OKLab/OKLCH)
const hexToRgb = (hex) => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
};
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLin = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function hexToOklch(hex) {
  const [r, g, b] = hexToRgb(hex).map(toLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.sqrt(a * a + B * B);
  let H = (Math.atan2(B, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { l: L, c: C, h: H };
}

function oklchToRgb({ l, c, h }) {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ].map(fromLin);
}

export function oklchToHex(o) {
  // reduce chroma until in gamut
  let c = o.c;
  let rgb;
  for (let i = 0; i < 40; i++) {
    rgb = oklchToRgb({ ...o, c });
    if (rgb.every((v) => v >= -0.001 && v <= 1.001)) break;
    c *= 0.93;
  }
  return '#' + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
}

export const oklchStr = (hex) => {
  const o = hexToOklch(hex);
  return `oklch(${(o.l * 100).toFixed(1)}% ${o.c.toFixed(3)} ${o.h.toFixed(1)})`;
};

export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(toLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const L_TARGETS = [0.975, 0.94, 0.885, 0.81, 0.71, 0.62, 0.53, 0.45, 0.37, 0.29, 0.21];

export function scale(hex) {
  const base = hexToOklch(hex);
  const out = {};
  STEPS.forEach((step, i) => {
    const l = L_TARGETS[i];
    const edge = Math.min(1, Math.abs(l - 0.62) / 0.36);
    const c = base.c * (1 - 0.65 * edge ** 1.6);
    out[step] = oklchToHex({ l, c, h: base.h });
  });
  return out;
}

const hueDist = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

export function buildDesignSystem(data) {
  const D = data.design;
  const solid = (list) => list.filter((c) => c.value && c.value.length === 7);
  const colors = solid(D.colors);
  const chromatic = colors.filter((c) => hexToOklch(c.value).c > 0.045);
  const neutrals = colors.filter((c) => hexToOklch(c.value).c <= 0.045);

  const roles = [];
  for (const c of chromatic) {
    const h = hexToOklch(c.value).h;
    if (roles.every((r) => hueDist(hexToOklch(r).h, h) > 28)) roles.push(c.value);
    if (roles.length === 3) break;
  }
  const primary = roles[0] || colors[0]?.value || '#3b82f6';
  const secondary = roles[1] || null;
  const accent = roles[2] || null;
  const neutralBase = neutrals.find((c) => {
    const l = hexToOklch(c.value).l;
    return l > 0.25 && l < 0.75;
  })?.value || '#71717a';

  const background = solid(D.bgColors)[0]?.value || '#ffffff';
  const foreground = solid(D.textColors)[0]?.value || '#111111';
  const border = solid(D.borderColors)[0]?.value || scale(neutralBase)[200];
  const dark = luminance(background) < 0.2;

  const palettes = { primary: scale(primary) };
  if (secondary) palettes.secondary = scale(secondary);
  if (accent) palettes.accent = scale(accent);
  palettes.neutral = scale(neutralBase);

  const semantic = {
    success: scale('#16a34a'),
    warning: scale('#f59e0b'),
    danger: scale('#dc2626'),
    info: scale('#0284c7'),
  };

  // type scale: map distinct px sizes (by usage) to xs…6xl
  const sizes = [...new Set(D.fontSizes.map((s) => parseFloat(s.value)).filter((n) => n >= 9 && n <= 160))].sort((a, b) => a - b);
  const NAMES = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl'];
  const body = parseFloat(D.fontSizes.find((s) => (s.tags || []).some((t) => t === 'p' || t === 'span' || t === 'li'))?.value || D.fontSizes[0]?.value || 16);
  const below = sizes.filter((s) => s < body).slice(-2);
  const above = sizes.filter((s) => s > body);
  const picked = [...below, body, ...pickSpread(above, NAMES.length - below.length - 1)];
  const offset = 2 - below.length;
  const typeScale = picked.map((px, i) => ({ name: NAMES[i + offset], px, rem: +(px / 16).toFixed(4) }));

  const families = D.fonts.slice(0, 4).map((f) => ({ family: f.value, stack: f.stack?.[0] || f.value, weights: (f.weights || []).sort(), usage: f.count, tags: f.tags || [] }));
  const heading = families.find((f) => f.tags.some((t) => /^h[1-3]$/.test(t))) || families[0];
  const bodyFont = families.find((f) => f.tags.some((t) => t === 'p')) || families[0];
  const mono = families.find((f) => /mono|code|courier/i.test(f.family));

  const radii = D.radii
    .map((r) => r.value)
    .filter((r) => !/%/.test(r) && !r.includes(' '))
    .map(parseFloat)
    .filter((n, i, a) => n > 0 && n < 2000 && a.indexOf(n) === i)
    .sort((a, b) => a - b)
    .slice(0, 7);
  const RN = ['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'];
  const radius = radii.map((px, i) => ({ name: px >= 999 ? 'full' : RN[i], px }));

  const shadows = D.shadows.slice(0, 6).map((s, i) => ({ name: ['xs', 'sm', 'md', 'lg', 'xl', '2xl'][i], value: s.value }));
  const spacing = [...new Set(D.spacing.map((s) => parseFloat(s.value)).filter((n) => n > 0 && n <= 256))].sort((a, b) => a - b).slice(0, 16);
  const durations = data.animations.motionTokens.durations.filter((d) => parseFloat(d.value) > 0).slice(0, 6);
  const easings = data.animations.motionTokens.easings.filter((e) => e.value && e.value !== 'ease').slice(0, 6);

  return {
    roles: { primary, secondary, accent, neutral: neutralBase, background, foreground, border },
    dark,
    palettes,
    semantic,
    typeScale,
    families,
    fonts: { heading, body: bodyFont, mono },
    lineHeights: D.lineHeights.slice(0, 6),
    weights: D.fontWeights.map((w) => w.value),
    radius,
    shadows,
    gradients: D.gradients.slice(0, 12).map((g) => g.value),
    spacing,
    durations,
    easings,
    cssVars: D.cssVars,
  };
}

function pickSpread(arr, n) {
  if (arr.length <= n) return arr;
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.round((i * (arr.length - 1)) / (n - 1))]);
  return [...new Set(out)];
}

const fontStack = (f) => (f ? f.stack : 'system-ui, sans-serif');

// ---- exports
export function exportCssVars(ds) {
  const lines = [':root {'];
  for (const [name, sc] of Object.entries({ ...ds.palettes, ...ds.semantic })) for (const [k, v] of Object.entries(sc)) lines.push(`  --color-${name}-${k}: ${v};`);
  lines.push(`  --color-background: ${ds.roles.background};`, `  --color-foreground: ${ds.roles.foreground};`, `  --color-border: ${ds.roles.border};`);
  lines.push(`  --font-heading: ${fontStack(ds.fonts.heading)};`, `  --font-body: ${fontStack(ds.fonts.body)};`);
  if (ds.fonts.mono) lines.push(`  --font-mono: ${fontStack(ds.fonts.mono)};`);
  ds.typeScale.forEach((t) => lines.push(`  --text-${t.name}: ${t.rem}rem; /* ${t.px}px */`));
  ds.radius.forEach((r) => lines.push(`  --radius-${r.name}: ${r.px >= 999 ? '9999px' : r.px + 'px'};`));
  ds.shadows.forEach((s) => lines.push(`  --shadow-${s.name}: ${s.value};`));
  ds.spacing.forEach((s, i) => lines.push(`  --space-${i + 1}: ${s}px;`));
  ds.durations.forEach((d, i) => lines.push(`  --duration-${i + 1}: ${d.value};`));
  ds.easings.forEach((e, i) => lines.push(`  --ease-${i + 1}: ${e.value};`));
  ds.gradients.slice(0, 6).forEach((g, i) => lines.push(`  --gradient-${i + 1}: ${g};`));
  lines.push('}');
  if (ds.cssVars.length) {
    lines.push('', '/* Variables originales del sitio */', ':root {');
    ds.cssVars.forEach((v) => lines.push(`  ${v.name}: ${v.value};`));
    lines.push('}');
  }
  return lines.join('\n');
}

export function exportTailwind(ds) {
  const l = ['@import "tailwindcss";', '', '@theme {'];
  for (const [name, sc] of Object.entries({ ...ds.palettes, ...ds.semantic })) for (const [k, v] of Object.entries(sc)) l.push(`  --color-${name}-${k}: ${oklchStr(v)};`);
  l.push(`  --color-background: ${oklchStr(ds.roles.background)};`, `  --color-foreground: ${oklchStr(ds.roles.foreground)};`, `  --color-border: ${oklchStr(ds.roles.border)};`, '');
  l.push(`  --font-heading: ${fontStack(ds.fonts.heading)};`, `  --font-sans: ${fontStack(ds.fonts.body)};`);
  if (ds.fonts.mono) l.push(`  --font-mono: ${fontStack(ds.fonts.mono)};`);
  l.push('');
  ds.typeScale.forEach((t) => l.push(`  --text-${t.name}: ${t.rem}rem;`));
  l.push('');
  ds.radius.forEach((r) => l.push(`  --radius-${r.name}: ${r.px >= 999 ? '9999px' : r.px / 16 + 'rem'};`));
  ds.shadows.forEach((s) => l.push(`  --shadow-${s.name}: ${s.value};`));
  ds.easings.forEach((e, i) => l.push(`  --ease-site-${i + 1}: ${e.value};`));
  l.push('}');
  return l.join('\n');
}

export function exportShadcn(ds) {
  const p = ds.palettes;
  const n = p.neutral;
  const pick = (hex) => oklchStr(hex);
  const fgOn = (hex) => (contrast(hex, '#ffffff') >= contrast(hex, '#0a0a0a') ? '#ffffff' : '#0a0a0a');
  const light = {
    background: ds.dark ? '#ffffff' : ds.roles.background,
    foreground: ds.dark ? n[950] : ds.roles.foreground,
    card: ds.dark ? '#ffffff' : ds.roles.background,
    'card-foreground': ds.dark ? n[950] : ds.roles.foreground,
    popover: '#ffffff',
    'popover-foreground': n[950],
    primary: ds.roles.primary,
    'primary-foreground': fgOn(ds.roles.primary),
    secondary: p.secondary ? p.secondary[100] : n[100],
    'secondary-foreground': p.secondary ? p.secondary[900] : n[900],
    muted: n[100],
    'muted-foreground': n[500],
    accent: p.accent ? p.accent[100] : n[100],
    'accent-foreground': p.accent ? p.accent[900] : n[900],
    destructive: ds.semantic.danger[600],
    border: ds.dark ? n[200] : ds.roles.border,
    input: n[200],
    ring: p.primary[400],
  };
  const dark = {
    background: ds.dark ? ds.roles.background : n[950],
    foreground: ds.dark ? ds.roles.foreground : n[50],
    card: n[900],
    'card-foreground': n[50],
    popover: n[900],
    'popover-foreground': n[50],
    primary: p.primary[400],
    'primary-foreground': fgOn(p.primary[400]),
    secondary: p.secondary ? p.secondary[800] : n[800],
    'secondary-foreground': n[50],
    muted: n[800],
    'muted-foreground': n[400],
    accent: p.accent ? p.accent[800] : n[800],
    'accent-foreground': n[50],
    destructive: ds.semantic.danger[500],
    border: n[800],
    input: n[800],
    ring: p.primary[500],
  };
  const r = ds.radius.find((x) => x.px >= 6 && x.px <= 16)?.px || 8;
  const block = (o) => Object.entries(o).map(([k, v]) => `  --${k}: ${pick(v)};`).join('\n');
  return `/* shadcn/ui theme — generado por XXCRA99R */\n:root {\n  --radius: ${r / 16}rem;\n${block(light)}\n}\n\n.dark {\n${block(dark)}\n}`;
}

export function exportDtcg(ds) {
  const t = { color: {}, font: { family: {}, size: {} }, radius: {}, shadow: {}, spacing: {}, duration: {}, easing: {} };
  for (const [name, sc] of Object.entries({ ...ds.palettes, ...ds.semantic })) {
    t.color[name] = {};
    for (const [k, v] of Object.entries(sc)) t.color[name][k] = { $type: 'color', $value: v };
  }
  t.color.background = { $type: 'color', $value: ds.roles.background };
  t.color.foreground = { $type: 'color', $value: ds.roles.foreground };
  t.color.border = { $type: 'color', $value: ds.roles.border };
  if (ds.fonts.heading) t.font.family.heading = { $type: 'fontFamily', $value: ds.fonts.heading.stack };
  if (ds.fonts.body) t.font.family.body = { $type: 'fontFamily', $value: ds.fonts.body.stack };
  ds.typeScale.forEach((x) => (t.font.size[x.name] = { $type: 'dimension', $value: `${x.rem}rem` }));
  ds.radius.forEach((x) => (t.radius[x.name] = { $type: 'dimension', $value: `${x.px}px` }));
  ds.shadows.forEach((x) => (t.shadow[x.name] = { $type: 'shadow', $value: x.value }));
  ds.spacing.forEach((x, i) => (t.spacing[i + 1] = { $type: 'dimension', $value: `${x}px` }));
  ds.durations.forEach((x, i) => (t.duration[i + 1] = { $type: 'duration', $value: x.value }));
  ds.easings.forEach((x, i) => (t.easing[i + 1] = { $type: 'cubicBezier', $value: x.value }));
  return JSON.stringify(t, null, 2);
}

export function exportScss(ds) {
  const l = ['// Tokens — generado por XXCRA99R'];
  for (const [name, sc] of Object.entries({ ...ds.palettes, ...ds.semantic })) for (const [k, v] of Object.entries(sc)) l.push(`$color-${name}-${k}: ${v};`);
  l.push(`$color-background: ${ds.roles.background};`, `$color-foreground: ${ds.roles.foreground};`, `$font-heading: ${fontStack(ds.fonts.heading)};`, `$font-body: ${fontStack(ds.fonts.body)};`);
  ds.typeScale.forEach((t) => l.push(`$text-${t.name}: ${t.rem}rem;`));
  ds.radius.forEach((r) => l.push(`$radius-${r.name}: ${r.px}px;`));
  ds.shadows.forEach((s) => l.push(`$shadow-${s.name}: ${s.value};`));
  ds.durations.forEach((d, i) => l.push(`$duration-${i + 1}: ${d.value};`));
  ds.easings.forEach((e, i) => l.push(`$ease-${i + 1}: ${e.value};`));
  return l.join('\n');
}

export function exportDesignMd(data, ds, anim) {
  const A = data.animations;
  const libs = data.libraries;
  return `# DESIGN.md — ${data.meta.title || data.meta.host}

> Especificación de diseño extraída de ${data.meta.url} por XXCRA99R (${data.meta.capturedAt}).
> Pensada para que un agente de código reproduzca el estilo visual y el movimiento.

## Stack detectado
${libs.map((l) => `- ${l.name}${l.version ? ` ${l.version}` : ''} _(${l.category})_`).join('\n') || '- —'}

## Color
Tema base: **${ds.dark ? 'oscuro' : 'claro'}**

| Rol | Valor | OKLCH |
|---|---|---|
${Object.entries(ds.roles).filter(([, v]) => v).map(([k, v]) => `| ${k} | \`${v}\` | \`${oklchStr(v)}\` |`).join('\n')}

Colores más usados: ${data.design.colors.slice(0, 16).map((c) => `\`${c.value}\``).join(' ')}

Escalas (50→950):
${Object.entries(ds.palettes).map(([n, s]) => `- **${n}**: ${Object.values(s).map((v) => `\`${v}\``).join(' ')}`).join('\n')}

Contraste de texto (pares reales):
${data.design.contrastPairs.filter((p) => { const [a, b] = p.value.split('|'); return a !== b && a.length === 7; }).slice(0, 8).map((p) => {
  const [fg, bg] = p.value.split('|');
  const r = contrast(fg, bg);
  return `- \`${fg}\` sobre \`${bg}\` → ${r.toFixed(2)}:1 ${r >= 4.5 ? '✅ AA' : r >= 3 ? '⚠️ AA grande' : '❌'}`;
}).join('\n')}

## Tipografía
${ds.families.map((f) => `- **${f.family}** — pesos ${f.weights.join(', ')} · usada ${f.usage}× en ${f.tags.slice(0, 6).join(', ')}`).join('\n')}
- Encabezados: \`${fontStack(ds.fonts.heading)}\`
- Texto: \`${fontStack(ds.fonts.body)}\`

Escala: ${ds.typeScale.map((t) => `${t.name} ${t.px}px`).join(' · ')}
Interlineados frecuentes: ${ds.lineHeights.map((l) => l.value).join(', ')}
@font-face: ${data.design.fontFaces.length} (${[...new Set(data.design.fontFaces.map((f) => f.family))].join(', ')})

## Forma
- Radios: ${ds.radius.map((r) => `${r.name} ${r.px}px`).join(' · ') || '—'}
- Sombras:
${ds.shadows.map((s) => `  - ${s.name}: \`${s.value}\``).join('\n') || '  - —'}
- Espaciado frecuente: ${ds.spacing.map((s) => s + 'px').join(', ')}
- Degradados:
${ds.gradients.slice(0, 6).map((g) => `  - \`${g}\``).join('\n') || '  - —'}

## Movimiento
- Duraciones: ${ds.durations.map((d) => `${d.value} (${d.count}×)`).join(', ') || '—'}
- Easings: ${ds.easings.map((e) => `\`${e.value}\` (${e.count}×)`).join(', ') || '—'}
- @keyframes: ${A.keyframes.length} · reglas animadas: ${A.animatedRules.length} · estados hover/focus: ${A.stateRules.length}
- Scroll-driven CSS: ${A.scrollDriven.length} · View Transitions: ${A.viewTransitions.length}
- Animaciones activas al capturar: ${A.running.length}
${A.libraryData?.gsap ? `- GSAP ${A.libraryData.gsap.version}: ${A.libraryData.gsap.tweens.length} tweens, ${(A.libraryData.gsap.scrollTriggers || []).length} ScrollTriggers` : ''}
${anim ? `\nResumen por tipo:\n${anim.sections.map((s) => `- ${s.title}: ${s.items.length}`).join('\n')}` : ''}

Nombres de @keyframes: ${[...new Set(A.keyframes.map((k) => k.name))].slice(0, 40).map((n) => `\`${n}\``).join(' ') || '—'}

## Assets
- Imágenes: ${data.assets.images.length} · SVG: ${data.assets.svgs.length} · Vídeos: ${data.assets.videos.length}

## Reglas para reproducirlo
1. Usa las variables de \`tokens/tokens.css\` (o \`tokens/tailwind.css\` con Tailwind v4).
2. Copia las animaciones desde \`animations/\` — los @keyframes y transiciones son el código original del sitio.
3. Respeta los easings y duraciones de arriba para que el movimiento se sienta igual.
`;
}
