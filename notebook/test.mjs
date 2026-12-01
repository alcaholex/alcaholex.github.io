// Throttled load tests, offline revisit and quality screenshots for the notebook reader.
//   node test.mjs [url] [--shots dir]
// url defaults to the local server (node serve.mjs). Run against https://alex.li/3004a-engineering-notebook/ too:
// the distance to the origin is part of what's measured.
import puppeteer from 'puppeteer-core';
import { existsSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const args = process.argv.slice(2);
const URL_ = args.find((a) => a.startsWith('http')) || 'http://localhost:8787/3004a-engineering-notebook/';
const shotsDir = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const executablePath = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => p && existsSync(p));

// slow 3G as WebPageTest/Lighthouse define it: 400 ms RTT, 400 kbit/s both ways.
const PROFILES = {
  'slow 3G': { latency: 400, down: 400e3 / 8, up: 400e3 / 8, failRate: 0 },
  '3G + 20% failed requests': { latency: 300, down: 1.6e6 / 8, up: 750e3 / 8, failRate: 0.2 },
};
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kb = (b) => (b / 1024).toFixed(0) + ' KB';

async function measure(browser, name, p) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(PHONE);
  await page.setBypassServiceWorker(true);
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: p.latency, downloadThroughput: p.down, uploadThroughput: p.up });
  let t0 = null;
  const done = [];
  cdp.on('Network.requestWillBeSent', (e) => { if (t0 === null && e.type === 'Document') t0 = e.timestamp; });
  cdp.on('Network.loadingFinished', (e) => done.push({ ts: e.timestamp, bytes: e.encodedDataLength }));
  let failed = 0;
  if (p.failRate) {
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.isInterceptResolutionHandled()) return;
      if (r.resourceType() !== 'document' && Math.random() < p.failRate) { failed++; r.abort('connectionreset'); } else r.continue();
    });
  }
  await page.evaluateOnNewDocument(() => {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  });
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 120e3 });
  await page.waitForFunction(() => document.querySelector('.pg[data-i="0"]').classList.contains('has'), { timeout: 120e3 });
  await sleep(500);
  const lcp = await page.evaluate(() => window.__lcp);
  const before = done.filter((d) => (d.ts - t0) * 1000 <= lcp + 50).reduce((s, d) => s + d.bytes, 0);

  // Scroll through 10 pages, a page every 2 s, then let loading settle.
  for (let k = 1; k <= 10; k++) {
    await page.evaluate((k) => document.querySelector(`.pg[data-i="${k}"]`).scrollIntoView({ block: 'start' }), k);
    await sleep(2000);
  }
  const t = Date.now();
  await page.waitForFunction(() => [...document.querySelectorAll('.pg')].slice(0, 11).every((e) => e.classList.contains('has') || e.querySelector('.retry')), { timeout: 120e3 }).catch(() => {});
  await sleep(1500);
  const state = await page.evaluate(() => {
    const els = [...document.querySelectorAll('.pg')].slice(0, 11);
    return { loaded: els.filter((e) => e.classList.contains('has')).length, retry: els.filter((e) => e.querySelector('.retry')).length };
  });
  const after = done.reduce((s, d) => s + d.bytes, 0);
  await ctx.close();
  return { name, lcp, before, after, settle: Date.now() - t, failed, ...state };
}

async function offline() {
  const dir = mkdtempSync(join(tmpdir(), 'nb-offline-'));
  try {
    let b = await puppeteer.launch({ executablePath, headless: true, userDataDir: dir });
    let page = await b.newPage();
    await page.setViewport(PHONE);
    await page.goto(URL_, { waitUntil: 'load' });
    for (let k = 1; k <= 4; k++) {
      await page.evaluate((k) => document.querySelector(`.pg[data-i="${k}"]`).scrollIntoView({ block: 'start' }), k);
      await sleep(800);
    }
    await page.evaluate(() => navigator.serviceWorker.ready);
    await sleep(2500);
    await b.close();
    // Same profile, no network at all: every request goes to a dead proxy.
    b = await puppeteer.launch({ executablePath, headless: true, userDataDir: dir, args: ['--proxy-server=127.0.0.1:9', '--proxy-bypass-list=<-loopback>'] });
    page = await b.newPage();
    await page.setViewport(PHONE);
    await page.goto(URL_ + '#page=ii', { waitUntil: 'load', timeout: 30e3 }).catch((e) => e);
    await sleep(3000);
    const r = await page.evaluate(() => ({
      title: document.title,
      loaded: [...document.querySelectorAll('.pg')].slice(0, 5).map((e) => e.classList.contains('has')),
    })).catch((e) => ({ error: String(e) }));
    await b.close();
    return r;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function shots(browser) {
  mkdirSync(shotsDir, { recursive: true });
  const targets = (await (async () => {
    const p = await browser.newPage();
    await p.goto(URL_, { waitUntil: 'domcontentloaded' });
    const labels = await p.evaluate(() => JSON.parse(document.getElementById('meta').textContent).labels);
    await p.close();
    return labels;
  })());
  const pick = (process.env.SHOT_PAGES || 'iv,88,143,341').split(',').filter((l) => targets.includes(l));
  for (const [dev, vp] of [['phone', PHONE], ['desktop', { width: 1440, height: 900, deviceScaleFactor: 2 }]]) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport(vp);
    for (const label of pick) {
      await page.goto(URL_ + '#page=' + label, { waitUntil: 'load' });
      await page.waitForFunction((l) => document.getElementById('page-' + l).classList.contains('has'), {}, label);
      await sleep(800);
      await page.screenshot({ path: join(shotsDir, `${dev}-${label}.png`) });
    }
    await ctx.close();
  }
  console.log('screenshots →', shotsDir);
}

const browser = await puppeteer.launch({ executablePath, headless: true });
console.log('testing', URL_);
for (const [name, p] of Object.entries(PROFILES)) {
  const r = await measure(browser, name, p);
  console.log(`\n${r.name}`);
  console.log(`  first page visible   ${(r.lcp / 1000).toFixed(2)} s   (budget 3 s on slow 3G)`);
  console.log(`  bytes before it      ${kb(r.before)}   (budget 150 KB)`);
  console.log(`  bytes after 10 pages ${kb(r.after)}`);
  console.log(`  pages 1–11 loaded    ${r.loaded}/11, ${r.retry} showing retry${r.failed ? `, ${r.failed} requests failed on purpose` : ''}`);
}
const off = await offline();
console.log('\noffline revisit', JSON.stringify(off));
if (shotsDir) await shots(browser);
await browser.close();
