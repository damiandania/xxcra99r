// Shared helpers for the side panel.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function bytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

const EXT_BY_TYPE = {
  'text/css': '.css',
  'text/javascript': '.js',
  'application/javascript': '.js',
  'application/json': '.json',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
  'font/woff2': '.woff2',
  'font/woff': '.woff',
  'font/ttf': '.ttf',
  'font/otf': '.otf',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3',
  'text/html': '.html',
};

// Turn a URL into a safe relative file path: host/path/file.ext
export function urlToPath(url, { fallbackExt = '', contentType = '' } = {}) {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:') return `data/${hashStr(url)}${fallbackExt}`;
    let path = decodeURIComponent(u.pathname);
    if (path.endsWith('/')) path += 'index';
    path = path
      .split('/')
      .filter(Boolean)
      .map((seg) => seg.replace(/[<>:"\\|?*\x00-\x1f]/g, '_').slice(0, 80))
      .join('/');
    const last = path.split('/').pop() || 'index';
    const hasExt = /\.[a-z0-9]{1,6}$/i.test(last);
    if (u.search) path += `_${hashStr(u.search)}`;
    if (!hasExt || u.search) {
      const ext = (hasExt ? last.match(/\.[a-z0-9]{1,6}$/i)[0] : '') || EXT_BY_TYPE[contentType.split(';')[0].trim()] || fallbackExt;
      path += ext;
    }
    return `${u.host.replace(/:/g, '_')}/${path || 'index' + fallbackExt}`;
  } catch {
    return `misc/${hashStr(url)}${fallbackExt}`;
  }
}

export function absolutizeCss(css, base) {
  if (!css || !base) return css;
  const fix = (u) => {
    if (/^(data:|https?:|blob:|#|about:)/i.test(u)) return u;
    try {
      return new URL(u, base).href;
    } catch {
      return u;
    }
  };
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (_m, q, u) => `url(${q}${fix(u.trim())}${q})`)
    .replace(/@import\s+(['"])([^'"]+)\1/g, (_m, q, u) => `@import ${q}${fix(u)}${q}`);
}

export async function fetchWithTimeout(url, { timeout = 20000, as = 'text' } = {}) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, credentials: 'include', cache: 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentType = res.headers.get('content-type') || '';
    const sourceMapHeader = res.headers.get('sourcemap') || res.headers.get('x-sourcemap');
    const body = as === 'text' ? await res.text() : await res.arrayBuffer();
    return { body, contentType, sourceMapHeader, size: as === 'text' ? body.length : body.byteLength };
  } finally {
    clearTimeout(id);
  }
}

// Run async tasks with limited concurrency.
export async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try {
        results[idx] = await fn(items[idx], idx);
      } catch (e) {
        results[idx] = { error: String(e?.message || e) };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

// Naive but robust JS pretty-printer for minified snippets: tracks strings, template literals,
// comments and regex-ish literals, breaks lines on ; { } and indents by brace depth.
export function prettyJs(src, maxLen = 200000) {
  if (!src) return '';
  if (src.length > maxLen) src = src.slice(0, maxLen);
  const lines = src.split('\n');
  const avg = src.length / lines.length;
  if (avg < 160) return src; // already formatted
  let out = '';
  let depth = 0;
  let paren = 0;
  let i = 0;
  const nl = () => {
    out = out.replace(/[ \t]+$/, '');
    out += '\n' + '  '.repeat(Math.max(0, depth));
  };
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') j++;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '/' && n === '/') {
      const j = src.indexOf('\n', i);
      const end = j === -1 ? src.length : j;
      out += src.slice(i, end);
      i = end;
      continue;
    }
    if (c === '/' && n === '*') {
      const j = src.indexOf('*/', i + 2);
      const end = j === -1 ? src.length : j + 2;
      out += src.slice(i, end);
      i = end;
      continue;
    }
    if (c === '(') paren++;
    if (c === ')') paren = Math.max(0, paren - 1);
    if (c === '{') {
      out += ' {';
      depth++;
      nl();
    } else if (c === '}') {
      depth = Math.max(0, depth - 1);
      nl();
      out += '}';
      if (n && n !== ';' && n !== ',' && n !== ')' && n !== '.') nl();
    } else if (c === ';' && paren === 0) {
      out += ';';
      if (n !== '}') nl();
    } else if (c === '\n') {
      nl();
    } else {
      out += c;
    }
    i++;
  }
  return out.replace(/\n\s*\n/g, '\n').trim();
}

// Pretty CSS from CSSOM text (one rule per line) -> readable blocks
export function prettyCss(css) {
  if (!css) return '';
  const lines = css.split('\n');
  if (css.length / lines.length < 200) return css;
  let out = '';
  let depth = 0;
  let inStr = null;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (inStr) {
      out += c;
      if (c === inStr && css[i - 1] !== '\\') inStr = null;
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = c;
      out += c;
    } else if (c === '{') {
      depth++;
      out = out.trimEnd() + ' {\n' + '  '.repeat(depth);
    } else if (c === '}') {
      depth = Math.max(0, depth - 1);
      out = out.trimEnd() + '\n' + '  '.repeat(depth) + '}\n' + '  '.repeat(depth);
    } else if (c === ';') {
      out += ';\n' + '  '.repeat(depth);
    } else if (c === '\n') {
      continue;
    } else out += c;
  }
  return out.replace(/\n\s*\n/g, '\n').trim();
}

// Serialize a sanitized value (from the page's safe()) back into JS source.
export function toJs(v, indent = 0) {
  const pad = '  '.repeat(indent);
  const pad1 = '  '.repeat(indent + 1);
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') {
    if (v === 'Infinity' || v === '-Infinity' || v === 'NaN') return v;
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    const inner = v.map((x) => toJs(x, indent + 1));
    if (inner.join(', ').length < 70 && !inner.some((s) => s.includes('\n'))) return `[${inner.join(', ')}]`;
    return `[\n${inner.map((s) => pad1 + s).join(',\n')}\n${pad}]`;
  }
  if (typeof v === 'object') {
    if (v.__fn) return v.__fn;
    if ('__el' in v) return JSON.stringify(v.__el || '?');
    if (v.__node) return `/* ${v.__node} */ null`;
    if (v.__win) return 'window';
    const keys = Object.keys(v);
    if (!keys.length) return '{}';
    const entries = keys.map((k) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${toJs(v[k], indent + 1)}`);
    if (entries.join(', ').length < 70 && !entries.some((s) => s.includes('\n'))) return `{ ${entries.join(', ')} }`;
    return `{\n${entries.map((s) => pad1 + s).join(',\n')}\n${pad}}`;
  }
  return String(v);
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function slug(s) {
  return String(s || 'item')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'item';
}
