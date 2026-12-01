// Shared by the Worker and the local test server (serve.mjs), so both send identical headers.
export const BASE = '/3004a-engineering-notebook';

const TYPES = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  avif: 'image/avif',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

// p/ (page images), d/ (data) and dl/ (PDFs) have content hashes in their paths, so they never change.
export const isImmutable = (key) => /^(p|d|dl)\//.test(key);

export function headersFor(key) {
  const ext = key.slice(key.lastIndexOf('.') + 1);
  return {
    'content-type': TYPES[ext] || 'application/octet-stream',
    'cache-control': isImmutable(key) ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    ...(ext === 'pdf' ? { 'accept-ranges': 'bytes' } : {}),
  };
}

// Maps a URL path to a bucket key; null = outside the reader.
export function keyFor(pathname) {
  if (!pathname.startsWith(BASE + '/')) return null;
  let key = decodeURIComponent(pathname.slice(BASE.length + 1));
  if (key === '' || key.endsWith('/')) key += 'index.html';
  if (key.includes('..')) return null;
  return key;
}
