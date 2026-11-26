// Full-size report of a comparison saved by the Comparar tab: report.html?id=<id>#<page>-<width>
import { REPORT_CSS, reportBody, wireReport } from '../lib/compare.js';
import { getCompare } from '../lib/store.js';

const id = new URLSearchParams(location.search).get('id');
const saved = id ? await getCompare(id) : null;
const style = document.createElement('style');
style.textContent = REPORT_CSS;
document.head.append(style);
if (!saved) {
  document.body.innerHTML = '<main><h1>Comparación no encontrada</h1><p class="meta">Puede que se haya borrado desde la pestaña Comparar.</p></main>';
} else {
  const urls = Object.fromEntries(Object.entries(saved.images).map(([name, blob]) => [name, URL.createObjectURL(blob)]));
  document.title = `Comparación · ${new URL(saved.run.original).host}`;
  document.body.innerHTML = reportBody(saved.run, (name) => urls[name] || '');
  wireReport(document);
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
}
