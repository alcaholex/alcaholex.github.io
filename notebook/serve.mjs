// Local stand-in for the Worker: serves build/ with the same headers, plus gzip (Cloudflare compresses at the edge),
// ETag/304 and byte ranges.   node serve.mjs [port]   →  http://localhost:8787/3004a-engineering-notebook/
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { BASE, headersFor, keyFor } from './worker/headers.mjs';

const ROOT = join(import.meta.dirname, 'build');
const port = Number(process.argv[2]) || 8787;

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === BASE) { res.writeHead(301, { location: BASE + '/' }); return res.end(); }
  const key = keyFor(url.pathname);
  let data;
  try {
    if (key === null || !(await stat(join(ROOT, key))).isFile()) throw 0;
    data = await readFile(join(ROOT, key));
  } catch { res.writeHead(404); return res.end('not found'); }

  const h = headersFor(key);
  const etag = '"' + createHash('md5').update(data).digest('hex') + '"';
  h.etag = etag;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }

  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    let start = m[1] === '' ? data.length - Number(m[2]) : Number(m[1]);
    let end = m[1] === '' || m[2] === '' ? data.length - 1 : Math.min(Number(m[2]), data.length - 1);
    if (start > end || start >= data.length) { res.writeHead(416, { 'content-range': `bytes */${data.length}` }); return res.end(); }
    res.writeHead(206, { ...h, 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 });
    return res.end(req.method === 'HEAD' ? undefined : data.subarray(start, end + 1));
  }
  if (/^(text|application\/(json|manifest))/.test(h['content-type']) && /gzip/.test(req.headers['accept-encoding'] || '')) {
    data = gzipSync(data, { level: 9 });
    h['content-encoding'] = 'gzip';
    h.vary = 'accept-encoding';
  }
  h['content-length'] = data.length;
  res.writeHead(200, h);
  res.end(req.method === 'HEAD' ? undefined : data);
}).listen(port, () => console.log(`serving http://localhost:${port}${BASE}/`));
