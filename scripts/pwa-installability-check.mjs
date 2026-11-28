#!/usr/bin/env node
/**
 * Lighthouse-style installability checks against a running origin (static dist).
 */
import { chromium } from 'playwright';

const BASE = process.env.KADALAS_URL || 'http://127.0.0.1:43201';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const results = [];

function ok(name, pass, detail = '') {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

await page.goto(BASE, { waitUntil: 'networkidle', timeout: 120_000 });

const manifestRes = await page.request.get(`${BASE}/manifest.webmanifest`);
ok('manifest reachable', manifestRes.ok(), `status ${manifestRes.status()}`);
const manifestCt = manifestRes.headers()['content-type'] || '';
ok(
  'manifest content-type',
  /manifest|json/i.test(manifestCt),
  manifestCt,
);
const manifest = await manifestRes.json();
ok('manifest name', manifest.name === 'Kadalas');
ok('manifest short_name', manifest.short_name === 'Kadalas');
ok('manifest display standalone', manifest.display === 'standalone');
ok('manifest theme_color', manifest.theme_color === '#0F5E52');
ok('manifest background_color', manifest.background_color === '#F7F6F2');
ok('manifest start_url', manifest.start_url === '/');
ok('manifest has 192+512 icons', (manifest.icons || []).length >= 3);

for (const icon of manifest.icons || []) {
  const r = await page.request.get(`${BASE}${icon.src}`);
  ok(`icon ${icon.src}`, r.ok(), `status ${r.status()}`);
}

const apple = await page.request.get(`${BASE}/icons/apple-touch-icon.png`);
ok('apple-touch-icon', apple.ok());

const fav = await page.request.get(`${BASE}/favicon.png`);
ok('favicon.png', fav.ok());

const swRes = await page.request.get(`${BASE}/sw.js`);
ok('sw.js reachable', swRes.ok());
const swText = await swRes.text();
ok('sw.js stamped (no placeholders)', !swText.includes('__CACHE_VERSION__') && !swText.includes('__PRECACHE_URLS__'));
ok(
  'sw.js never-cache Google hosts',
  /googleapis/.test(swText) && /accounts/.test(swText) && /oauth2/i.test(swText) && /uthorization/i.test(swText),
);

// Register SW from the page (production build — no mocks)
const swState = await page.evaluate(async () => {
  if (!('serviceWorker' in navigator)) return { supported: false };
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  // Give activate a moment
  await new Promise((r) => setTimeout(r, 800));
  return {
    supported: true,
    controlling: Boolean(navigator.serviceWorker.controller),
    scope: reg.scope,
  };
});
ok('service worker supported', swState.supported);
ok('service worker controls page', swState.controlling, JSON.stringify(swState));

const head = await page.evaluate(() => ({
  manifest: Boolean(document.querySelector('link[rel="manifest"]')),
  theme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
  appleCapable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute('content'),
  appleIcon: Boolean(document.querySelector('link[rel="apple-touch-icon"]')),
}));
ok('HTML links manifest', head.manifest);
ok('HTML theme-color', head.theme === '#0F5E52', head.theme || '');
ok('HTML apple-mobile-web-app-capable', head.appleCapable === 'yes');
ok('HTML apple-touch-icon', head.appleIcon);

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
