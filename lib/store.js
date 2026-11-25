// Capture history in IndexedDB. Two stores: light "meta" rows for listing, heavy "sessions" for the data.
// Comparisons (Comparar tab): "compares" for the results, "compareImages" for their screenshots.
const DB_NAME = 'xxcra99r';
const DB_VERSION = 2;
let dbp = null;

function db() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('meta')) {
        const m = d.createObjectStore('meta', { keyPath: 'id' });
        m.createIndex('capturedAt', 'capturedAt');
        m.createIndex('crawlId', 'crawlId');
      }
      if (!d.objectStoreNames.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('compares')) d.createObjectStore('compares', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('compareImages')) d.createObjectStore('compareImages', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

const done = (tx) => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = () => rej(tx.error);
  tx.onabort = () => rej(tx.error || new Error('aborted'));
});
const reqP = (r) => new Promise((res, rej) => {
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});

export async function saveEntry(meta, session) {
  const d = await db();
  const tx = d.transaction(['meta', 'sessions'], 'readwrite');
  tx.objectStore('meta').put(meta);
  if (session) tx.objectStore('sessions').put({ id: meta.id, session });
  await done(tx);
}

export async function listEntries() {
  const d = await db();
  const rows = await reqP(d.transaction('meta').objectStore('meta').getAll());
  return rows.sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || ''));
}

export async function getMeta(id) {
  const d = await db();
  return reqP(d.transaction('meta').objectStore('meta').get(id));
}

export async function getSession(id) {
  const d = await db();
  const row = await reqP(d.transaction('sessions').objectStore('sessions').get(id));
  return row?.session || null;
}

export async function deleteEntry(id) {
  const d = await db();
  const meta = await getMeta(id);
  const ids = [id, ...(meta?.pageIds || [])];
  const tx = d.transaction(['meta', 'sessions'], 'readwrite');
  for (const x of ids) {
    tx.objectStore('meta').delete(x);
    tx.objectStore('sessions').delete(x);
  }
  await done(tx);
}

export async function clearAll() {
  const d = await db();
  const tx = d.transaction(['meta', 'sessions'], 'readwrite');
  tx.objectStore('meta').clear();
  tx.objectStore('sessions').clear();
  await done(tx);
}

// ------------------------------------------------------------------ comparisons
export async function saveCompare(run, images) {
  const d = await db();
  const tx = d.transaction(['compares', 'compareImages'], 'readwrite');
  tx.objectStore('compares').put(run);
  tx.objectStore('compareImages').put({ id: run.id, images });
  await done(tx);
}

export async function listCompares() {
  const d = await db();
  const rows = await reqP(d.transaction('compares').objectStore('compares').getAll());
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

export async function getCompare(id) {
  const d = await db();
  const tx = d.transaction(['compares', 'compareImages']);
  const [run, imgs] = await Promise.all([reqP(tx.objectStore('compares').get(id)), reqP(tx.objectStore('compareImages').get(id))]);
  return run ? { run, images: imgs?.images || {} } : null;
}

export async function deleteCompare(id) {
  const d = await db();
  const tx = d.transaction(['compares', 'compareImages'], 'readwrite');
  tx.objectStore('compares').delete(id);
  tx.objectStore('compareImages').delete(id);
  await done(tx);
}

export async function usage() {
  try {
    const e = await navigator.storage.estimate();
    return e.usage || 0;
  } catch {
    return 0;
  }
}
