// Page discovery for multi-page captures: robots.txt → sitemaps (incl. sitemap indexes) + the
// links found in the page's nav / header / footer. Returns a de-duplicated list ready for a checklist.
import { fetchWithTimeout, pool } from './util.js';

// Never visit links that could change state on a signed-in site.
export const UNSAFE = /(log-?out|sign-?out|signoff|delete|remove|destroy|unsubscribe|cancel-?subscription|cart\/(add|clear|remove)|add-to-cart|checkout|\/wp-admin|\/admin\b|\/account\/delete|\?action=|token=|\/api\/)/i;
const NOT_PAGE = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|zip|rar|7z|gz|mp4|webm|mov|mp3|wav|woff2?|ttf|otf|css|js|json|xml|txt|csv|xlsx?|docx?|pptx?|dmg|exe)(\?|$)/i;

const hostKey = (h) => h.replace(/^www\./, '');

export function normalizeUrl(u, base) {
  try {
    const x = new URL(u, base);
    if (!/^https?:$/.test(x.protocol)) return null;
    x.hash = '';
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|mc_)/.test(k)) x.searchParams.delete(k);
    let s = x.href;
    if (x.pathname !== '/' && s.endsWith('/') && !x.search) s = s.slice(0, -1);
    return s;
  } catch {
    return null;
  }
}

async function readSitemaps(origin, progress) {
  const found = new Map(); // url -> {lastmod, priority}
  const queue = [];
  const seen = new Set();
  try {
    const robots = (await fetchWithTimeout(`${origin}/robots.txt`, { timeout: 8000 })).body;
    for (const m of robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)) queue.push(m[1]);
  } catch {}
  if (!queue.length) queue.push(`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`);
  let n = 0;
  while (queue.length && n < 40 && found.size < 3000) {
    const batch = queue.splice(0, 5).filter((u) => !seen.has(u));
    batch.forEach((u) => seen.add(u));
    await pool(batch, 5, async (smUrl) => {
      n++;
      try {
        const { body } = await fetchWithTimeout(smUrl, { timeout: 12000 });
        if (!/<(urlset|sitemapindex)/i.test(body)) return;
        const xml = new DOMParser().parseFromString(body, 'application/xml');
        const kids = [...xml.querySelectorAll('sitemap > loc')].map((l) => l.textContent.trim());
        // main/static pages first; profiles, tags, products and posts last
        const rank = (u) => (/(page|main|static|core|site|general|landing)/i.test(u) ? 0 : /(profile|user|author|tag|categor|product|post|article|blog|news|showcase|item|listing)/i.test(u) ? 2 : 1);
        queue.push(...kids.sort((a, b) => rank(a) - rank(b)));
        let taken = 0;
        xml.querySelectorAll('url').forEach((u) => {
          const loc = u.querySelector('loc')?.textContent.trim();
          if (!loc || found.size >= 3000 || taken >= 400) return;
          taken++;
          found.set(loc, { lastmod: u.querySelector('lastmod')?.textContent.trim() || '', priority: parseFloat(u.querySelector('priority')?.textContent) || null });
        });
        progress?.(`Sitemap: ${found.size} páginas…`);
      } catch {}
    });
  }
  return found;
}

// links: [{href, text, area}] collected in the page; currentUrl: the page the panel is on
export async function discoverPages(currentUrl, links, progress) {
  const base = new URL(currentUrl);
  const origin = base.origin;
  const pages = new Map();
  const add = (raw, src, extra = {}) => {
    const url = normalizeUrl(raw, currentUrl);
    if (!url) return;
    const u = new URL(url);
    if (hostKey(u.host) !== hostKey(base.host)) return;
    if (NOT_PAGE.test(u.pathname)) return;
    let p = pages.get(url);
    if (!p) {
      const segs = u.pathname.split('/').filter(Boolean);
      p = { url, path: u.pathname + u.search, depth: segs.length, section: segs.length ? '/' + segs[0] : '/', label: '', sources: new Set(), unsafe: UNSAFE.test(url) };
      pages.set(url, p);
    }
    p.sources.add(src);
    if (extra.text && !p.label) p.label = extra.text.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (extra.lastmod) p.lastmod = extra.lastmod;
    if (extra.priority != null) p.priority = extra.priority;
  };
  add(currentUrl, 'actual', { text: 'Página actual' });
  for (const l of links || []) add(l.href, l.area, { text: l.text });
  progress?.('Buscando sitemap.xml…');
  const sm = await readSitemaps(origin, progress);
  for (const [loc, info] of sm) add(loc, 'sitemap', info);

  // the same path with and without a query string (?r=0, ?ref=…) is one page
  for (const [url, p] of [...pages]) {
    const u = new URL(url);
    if (!u.search) continue;
    const bare = normalizeUrl(u.origin + u.pathname);
    const twin = pages.get(bare);
    if (twin && twin !== p) {
      p.sources.forEach((x) => twin.sources.add(x));
      if (!twin.label || twin.label === 'Página actual') twin.label ||= p.label;
      pages.delete(url);
    }
  }
  const list = [...pages.values()].map((p) => ({ ...p, sources: [...p.sources] }));
  // "principales": the current page, menu/header links and top-level sitemap pages
  for (const p of list) {
    const inMenu = p.sources.includes('nav') || p.sources.includes('header');
    p.main = !p.unsafe && (p.sources.includes('actual') || inMenu || (p.depth <= 1 && p.sources.includes('sitemap')) || (p.priority != null && p.priority >= 0.8));
    p.score = (p.sources.includes('actual') ? 100 : 0) + (inMenu ? 50 : 0) + (p.sources.includes('footer') ? 10 : 0) + (p.sources.includes('sitemap') ? 5 : 0) - p.depth * 3 + (p.priority || 0) * 10;
  }
  list.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  let mains = 0;
  for (const p of list) if (p.main && ++mains > 25) p.main = false;
  return { pages: list, sitemapCount: sm.size };
}
