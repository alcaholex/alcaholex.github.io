(() => {
'use strict';
const M = JSON.parse(document.getElementById('meta').textContent);
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => el.querySelectorAll(s);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const N = M.n, CH = M.chunk, SZ = ['t', 'r', 'z'];
const labelIdx = new Map(M.labels.map((l, i) => [l.toLowerCase(), i]));
const pagesEl = $('#pages'), pn = $('#pn');

// ---- network profile ----
const conn = navigator.connection || {};
let durR = 0;
const slowNet = () => conn.saveData || /(^|-)(2g|3g)$/.test(conn.effectiveType || '') || durR > 4000;
const maxActive = () => (slowNet() ? 2 : 4);
let fmt = 'w';
const avifReady = new Promise((res) => {
  const im = new Image();
  im.onload = () => res(im.width > 0);
  im.onerror = () => res(false);
  im.src = M.avifProbe;
}).then((ok) => { if (ok) fmt = 'a'; });

// ---- slots ----
const slots = [];
const first = $('.pg');
for (let i = 0; i < N; i++) {
  let el = first;
  if (i) {
    el = document.createElement('section');
    el.className = 'pg';
    el.dataset.i = i;
    el.id = 'page-' + M.labels[i];
    el.setAttribute('aria-label', 'page ' + M.labels[i]);
    pagesEl.append(el);
  }
  if (M.sizes) el.style.aspectRatio = M.sizes[i][0] + '/' + M.sizes[i][1];
  const num = document.createElement('span');
  num.className = 'num';
  num.textContent = M.labels[i];
  num.setAttribute('aria-hidden', 'true');
  el.append(num);
  slots.push({ i, el, img: null, have: -1, busy: false, fails: 0, near: false, vis: false, visSince: 0, text: false });
}
const s0 = slots[0], img0 = $('img', first);
s0.img = img0;
s0.busy = true;
const firstDone = () => { s0.busy = false; if (s0.have < 1) { s0.have = 1; first.classList.add('has'); } };
if (img0.complete && img0.naturalWidth) firstDone();
else {
  img0.addEventListener('load', firstDone, { once: true });
  img0.addEventListener('error', () => { s0.busy = false; s0.img = null; img0.remove(); pump(); }, { once: true });
}
history.scrollRestoration = 'manual';

// ---- data: manifest chunks, text chunks, toc ----
async function fetchJSON(url, tries = 4) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) {
      if (k >= tries - 1) throw e;
      await new Promise((res) => setTimeout(res, 800 * 3 ** k * (0.8 + Math.random() * 0.4)));
    }
  }
}
const memo = new Map();
function once(url) {
  if (!memo.has(url)) memo.set(url, fetchJSON(url).catch((e) => { memo.delete(url); throw e; }));
  return memo.get(url);
}
const chunkOf = (i) => once(M.m[Math.floor(i / CH)]).then((arr) => { decorate(Math.floor(i / CH), arr); return arr[i % CH]; });
const textOf = (i) => once(M.t[Math.floor(i / CH)]).then((arr) => arr[i % CH]);

const decorated = new Set();
function decorate(c, arr) {
  if (decorated.has(c)) return;
  decorated.add(c);
  arr.forEach((e, k) => {
    const s = slots[c * CH + k];
    if (!s.el.style.backgroundImage) s.el.style.backgroundImage = `url(${e.ph})`;
    for (const [x, y, w, h, target, name] of e.l) {
      const a = document.createElement('a');
      a.className = 'lk';
      a.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`;
      if (typeof target === 'number') {
        a.href = '#page=' + M.labels[target];
        a.setAttribute('aria-label', (name || 'go to page') + ', page ' + M.labels[target]);
      } else {
        a.href = target;
        a.target = '_blank';
        a.rel = 'noopener';
        a.setAttribute('aria-label', name || target);
      }
      s.el.append(a);
    }
  });
}

function loadText(s) {
  if (s.text) return;
  s.text = true;
  textOf(s.i).then((t) => {
    const d = document.createElement('div');
    d.className = 'sr';
    d.textContent = t;
    s.el.prepend(d);
  }, () => { s.text = false; });
}

// ---- image loading ----
let zoomMode = false;
function wantSize(s) {
  if (zoomMode && s.vis) return 2;
  if (!slowNet()) return 1;
  return s.vis && performance.now() - s.visSince > 1200 ? 1 : 0;
}

let active = 0;
function pump() {
  if (active >= maxActive()) return;
  const cur = current;
  const todo = slots
    .filter((s) => s.near && !s.busy && !s.stuck && s.have < wantSize(s))
    .sort((a, b) => (b.vis - a.vis) || Math.abs(a.i - cur) - Math.abs(b.i - cur));
  for (const s of todo) {
    if (active >= maxActive()) break;
    load(s, wantSize(s));
  }
}

async function load(s, size) {
  s.busy = true;
  active++;
  const t0 = performance.now();
  try {
    await avifReady;
    const e = await chunkOf(s.i);
    const url = e[fmt][size];
    const im = new Image();
    im.alt = '';
    im.decoding = 'async';
    im.src = url;
    await im.decode();
    if (size === 1) {
      const dt = performance.now() - t0;
      durR = durR ? durR * 0.6 + dt * 0.4 : dt;
    }
    if (size > s.have) {
      if (s.img) s.img.replaceWith(im); else s.el.prepend(im);
      s.img = im;
      s.have = size;
      s.el.classList.add('has');
    }
    s.fails = 0;
  } catch {
    s.fails++;
    if (s.fails <= 3) {
      active--;
      setTimeout(() => { s.busy = false; pump(); }, [1000, 3000, 8000][s.fails - 1] * (0.8 + Math.random() * 0.4));
      return;
    }
    showRetry(s);
  }
  s.busy = false;
  active--;
  pump();
}

function unstick(s) {
  if (!s.stuck) return;
  s.stuck.remove();
  s.stuck = null;
  s.fails = 0;
}
function showRetry(s) {
  if (s.stuck) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'retry';
  b.textContent = s.have < 0 ? 'couldn’t load page ' + M.labels[s.i] + ' · retry' : 'retry sharper image';
  b.addEventListener('click', () => { unstick(s); pump(); });
  s.stuck = b;
  s.el.append(b);
}
addEventListener('online', () => { slots.forEach(unstick); pump(); });

const near = new IntersectionObserver((es) => {
  for (const e of es) {
    const s = slots[e.target.dataset.i];
    s.near = e.isIntersecting;
    if (s.near) { chunkOf(s.i).catch(() => {}); loadText(s); }
  }
  pump();
}, { rootMargin: '150% 0px' });
const seen = new IntersectionObserver((es) => {
  for (const e of es) {
    const s = slots[e.target.dataset.i];
    if (e.isIntersecting && !s.vis) s.visSince = performance.now();
    s.vis = e.isIntersecting;
  }
  pump();
});
for (const s of slots) { near.observe(s.el); seen.observe(s.el); }
setInterval(() => { if (slowNet() || zoomMode) pump(); }, 700);
if (conn.addEventListener) conn.addEventListener('change', pump);

// pinch-zoom (or a browser's double-tap zoom) → sharper images for the visible pages
if (window.visualViewport) {
  visualViewport.addEventListener('resize', () => {
    const z = visualViewport.scale > 1.2;
    if (z !== zoomMode) { zoomMode = z; pump(); }
  });
}

// ---- current page, hash, resume ----
let current = 0;
function locate() {
  const y = scrollY + innerHeight * 0.3;
  let lo = 0, hi = N - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (slots[mid].el.offsetTop <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}
let raf = 0, idle = 0;
addEventListener('scroll', () => {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const c = locate();
    if (c !== current) {
      current = c;
      if (document.activeElement !== pn) pn.value = M.labels[c];
    }
    clearTimeout(idle);
    idle = setTimeout(() => {
      store.set('nb-last', M.labels[current]);
      history.replaceState(null, '', current ? '#page=' + M.labels[current] : location.pathname);
    }, 400);
  });
}, { passive: true });

function goTo(i, focus) {
  i = Math.max(0, Math.min(N - 1, i));
  slots[i].el.scrollIntoView({ block: 'start' });
  current = i;
  pn.value = M.labels[i];
  if (focus) { slots[i].el.tabIndex = -1; slots[i].el.focus({ preventScroll: true }); }
}
const findLabel = (v) => {
  v = String(v).trim().toLowerCase();
  return labelIdx.has(v) ? labelIdx.get(v) : -1;
};
function fromHash() {
  const m = /^#page=([^&]+)/.exec(location.hash);
  return m ? findLabel(decodeURIComponent(m[1])) : -1;
}
addEventListener('hashchange', () => {
  const i = fromHash();
  if (i >= 0) { closeAll(); goTo(i, true); }
});

$('#jump').addEventListener('submit', (e) => {
  e.preventDefault();
  const i = findLabel(pn.value);
  if (i < 0) { toast('no page “' + pn.value + '” · pages run ' + M.labels[0] + '–' + M.labels[N - 1]); pn.value = M.labels[current]; return; }
  pn.blur();
  goTo(i, true);
});
pn.addEventListener('focus', () => pn.select());
pn.addEventListener('blur', () => { pn.value = M.labels[current]; });

let tt;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(tt);
  tt = setTimeout(() => t.classList.remove('on'), 3000);
}

{
  let start = fromHash();
  if (start < 0) { const last = findLabel(store.get('nb-last') || ''); if (last > 0) { start = last; toast('picked up where you left off · page ' + M.labels[last]); } }
  if (start > 0) goTo(start);
}

// ---- dialogs ----
function closeAll() { for (const d of $$('dialog[open]')) d.close(); }
function open(id) {
  const d = document.getElementById(id);
  if (!d.open) { closeAll(); d.showModal(); }
  if (id === 'd-toc') fillToc();
  if (id === 'd-search') $('#sq').focus();
}
for (const b of $$('[data-open]')) b.addEventListener('click', () => open(b.dataset.open));
for (const b of $$('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
for (const d of $$('dialog')) d.addEventListener('click', (e) => { if (e.target === d) d.close(); });

// toc
let tocData = null;
function fillToc() {
  const d = $('#d-toc'), list = $('.toc', d), st = $('[data-status]', d);
  const mark = () => {
    let best = null;
    for (const a of list.children) { if (+a.dataset.p <= current) best = a; else break; }
    $$('[aria-current]', list).forEach((a) => a.removeAttribute('aria-current'));
    if (best) { const a = best.firstChild; a.setAttribute('aria-current', 'true'); a.scrollIntoView({ block: 'center' }); }
  };
  if (tocData) { mark(); return; }
  st.textContent = 'loading…';
  once(M.toc).then((toc) => {
    tocData = toc;
    const frag = document.createDocumentFragment();
    for (const [lvl, title, p] of toc) {
      const li = document.createElement('li');
      li.className = 'l' + Math.min(lvl, 4);
      li.dataset.p = p;
      const a = document.createElement('a');
      a.href = '#page=' + M.labels[p];
      a.append(title);
      const sm = document.createElement('small');
      sm.textContent = M.labels[p];
      a.append(sm);
      li.append(a);
      frag.append(li);
    }
    list.append(frag);
    st.textContent = '';
    mark();
  }, () => { st.textContent = 'couldn’t load the contents. check your connection and reopen this.'; });
}

// downloads
const fmtSize = (b) => (b >= 1e6 ? (b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + ' MB' : Math.round(b / 1e3) + ' KB');
for (const ul of $$('.dl-list')) {
  for (const p of M.pdfs) {
    const li = document.createElement('li'), a = document.createElement('a');
    a.href = p.url;
    a.download = p.name;
    const range = p.first == null ? '' : ' · pp. ' + M.labels[p.first] + '–' + M.labels[p.first + p.pages - 1];
    a.append(p.title);
    const sm = document.createElement('small');
    sm.textContent = fmtSize(p.bytes) + range;
    a.append(sm);
    li.append(a);
    ul.append(li);
  }
}

// search
let allText = null;
function loadAllText() {
  if (!allText) allText = Promise.all(M.t.map((u) => once(u))).then((cs) => cs.flat()).catch((e) => { allText = null; throw e; });
  return allText;
}
const sq = $('#sq'), sd = $('#d-search'), res = $('.results', sd), sst = $('[data-status]', sd);
let sTimer, sSeq = 0;
sq.addEventListener('input', () => { clearTimeout(sTimer); sTimer = setTimeout(search, 250); });
$('#sf').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(sTimer); search(); });
async function search() {
  const q = sq.value.trim().toLowerCase(), seq = ++sSeq;
  res.textContent = '';
  if (q.length < 2) { sst.textContent = ''; return; }
  if (!allText) sst.textContent = 'loading search…';
  let texts;
  try { texts = await loadAllText(); } catch { if (seq === sSeq) sst.textContent = 'couldn’t load search. check your connection and try again.'; return; }
  if (seq !== sSeq) return;
  const frag = document.createDocumentFragment();
  let n = 0;
  for (let i = 0; i < texts.length && n < 100; i++) {
    const t = texts[i], lo = t.toLowerCase();
    const at = lo.indexOf(q);
    if (at < 0) continue;
    n++;
    const a = document.createElement('a');
    a.href = '#page=' + M.labels[i];
    const sm = document.createElement('small');
    sm.textContent = 'page ' + M.labels[i];
    const sn = document.createElement('span');
    const from = Math.max(0, at - 50), to = Math.min(t.length, at + q.length + 70);
    const m = document.createElement('mark');
    m.textContent = t.slice(at, at + q.length);
    sn.append((from ? '…' : '') + t.slice(from, at).replace(/\n/g, ' '), m, t.slice(at + q.length, to).replace(/\n/g, ' ') + (to < t.length ? '…' : ''));
    a.append(sm, sn);
    const li = document.createElement('li');
    li.append(a);
    frag.append(li);
  }
  res.append(frag);
  sst.textContent = n ? (n >= 100 ? 'first 100 pages matching' : n + (n === 1 ? ' page' : ' pages') + ' matching') + ' “' + sq.value.trim() + '”' : 'nothing found for “' + sq.value.trim() + '”';
}

// zoom (double-click / double-tap on a page)
const zd = $('#d-zoom'), zs = $('.zs', zd);
pagesEl.addEventListener('dblclick', async (e) => {
  const el = e.target.closest('.pg');
  if (!el || e.target.closest('a,button')) return;
  const s = slots[el.dataset.i];
  if (!s.img) return;
  const fx = e.offsetX / el.clientWidth, fy = e.offsetY / el.clientHeight;
  const im = new Image();
  im.alt = 'page ' + M.labels[s.i] + ', zoomed';
  im.src = s.img.currentSrc || s.img.src;
  zs.replaceChildren(im);
  closeAll();
  zd.showModal();
  const center = () => { zs.scrollLeft = fx * zs.scrollWidth - zs.clientWidth / 2; zs.scrollTop = fy * zs.scrollHeight - zs.clientHeight / 2; };
  requestAnimationFrame(center);
  try {
    await avifReady;
    const url = (await chunkOf(s.i))[fmt][2];
    const big = new Image();
    big.alt = im.alt;
    big.src = url;
    await big.decode();
    if (zd.open && zs.firstChild === im) im.replaceWith(big);
  } catch { if (zd.open) toast('couldn’t load the zoomed image · showing the normal one'); }
});
zd.addEventListener('close', () => zs.replaceChildren());

// keyboard
addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest('input,textarea,select,dialog')) return;
  const k = e.key;
  if (k === 'ArrowRight' || k === 'j') { e.preventDefault(); goTo(current + 1); }
  else if (k === 'ArrowLeft' || k === 'k') { e.preventDefault(); goTo(current - 1); }
  else if (k === '/') { e.preventDefault(); open('d-search'); }
  else if (k === 't') { e.preventDefault(); open('d-toc'); }
  else if (k === 'g') { e.preventDefault(); pn.focus(); }
});

pump();
// Pages viewed before the service worker took control went straight to the network, so hand it their
// URLs to copy into its cache (they come out of the HTTP cache, no re-download) for offline revisits.
if ('serviceWorker' in navigator) addEventListener('load', () => {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then((reg) => {
    const urls = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => /\/[pd]\/[^/]+$/.test(u));
    reg.active.postMessage({ cache: urls });
  }).catch(() => {});
});
})();
