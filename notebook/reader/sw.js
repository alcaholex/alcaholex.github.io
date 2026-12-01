const VERSION = '{{VERSION}}';
const SHELL = 'nb-shell-' + VERSION;
const FILES = 'nb-files';
const BASE = new URL('./', self.location).href;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.add(BASE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('nb-shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(BASE)) return;
  const path = req.url.slice(BASE.length).split(/[?#]/)[0];
  // Match by path, not req.mode: clicking a download link is a navigation too, and must reach the PDF.
  if (path === '' || path === 'index.html') e.respondWith(shell(e));
  // p/ and d/ are content-hashed, so a cached copy is always correct. PDFs (dl/) are left to the browser.
  else if (/^[pd]\//.test(path)) e.respondWith(hashed(req));
});

self.addEventListener('message', (e) => {
  const urls = (e.data && e.data.cache || []).filter((u) => typeof u === 'string' && u.startsWith(BASE));
  e.waitUntil(caches.open(FILES).then((c) => Promise.all(urls.map((u) => c.match(u).then((hit) => hit || c.add(u)).catch(() => {})))));
});

// Serve the cached page right away (fast on bad networks, works offline) and refresh it in the background.
async function shell(e) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(BASE);
  const fresh = fetch(BASE, { cache: 'no-cache' }).then((res) => {
    if (res.ok) cache.put(BASE, res.clone());
    return res;
  });
  if (hit) {
    e.waitUntil(fresh.catch(() => {}));
    return hit;
  }
  return fresh;
}

async function hashed(req) {
  const cache = await caches.open(FILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.status === 200) cache.put(req, res.clone());
  return res;
}
