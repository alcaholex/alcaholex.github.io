import { BASE, headersFor, isImmutable, keyFor } from './headers.mjs';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === BASE) return Response.redirect(url.origin + BASE + '/' + url.search, 301);
    const key = keyFor(url.pathname);
    if (key === null) return new Response('not found', { status: 404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
    }

    const ranged = request.headers.has('range');
    const edge = caches.default;
    const cacheable = isImmutable(key) && !ranged && request.method === 'GET';
    if (cacheable) {
      const hit = await edge.match(request);
      if (hit) return hit;
    }

    const obj = await env.BUCKET.get(key, { onlyIf: request.headers, range: request.headers });
    if (obj === null) return new Response('not found', { status: 404, headers: { 'cache-control': 'no-cache' } });

    const headers = new Headers(headersFor(key));
    headers.set('etag', obj.httpEtag);
    headers.set('last-modified', obj.uploaded.toUTCString());

    if (!('body' in obj)) {
      const conditional = request.headers.has('if-none-match') || request.headers.has('if-modified-since');
      return new Response(null, { status: conditional ? 304 : 412, headers });
    }

    let status = 200;
    if (ranged && obj.range) {
      const { offset, length, suffix } = obj.range;
      const start = suffix !== undefined ? obj.size - suffix : offset ?? 0;
      const len = suffix !== undefined ? suffix : length ?? obj.size - start;
      headers.set('content-range', `bytes ${start}-${start + len - 1}/${obj.size}`);
      headers.set('content-length', String(len));
      status = 206;
    } else {
      headers.set('content-length', String(obj.size));
    }

    const res = new Response(request.method === 'HEAD' ? null : obj.body, { status, headers });
    if (cacheable && status === 200) ctx.waitUntil(edge.put(request, res.clone()));
    return res;
  },
};
