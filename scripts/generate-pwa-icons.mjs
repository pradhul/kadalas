#!/usr/bin/env node
/**
 * Generate Kadalas PWA icons: teal #0F5E52 square with white Manrope "K".
 * Outputs into public/icons/ and public/favicon.png.
 */
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const outDir = join(root, 'public', 'icons');
mkdirSync(outDir, { recursive: true });

const TEAL = '#0F5E52';
const PAPER = '#F7F6F2';

function markHtml(size, { maskable = false, letterScale = 0.55 } = {}) {
  // Maskable icons need ~20% safe zone padding
  const pad = maskable ? Math.round(size * 0.18) : 0;
  const inner = size - pad * 2;
  const radius = Math.round(inner * 0.16);
  const fontSize = Math.round(inner * letterScale);
  return `<!doctype html><html><head>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@700&display=swap" rel="stylesheet"/>
<style>
  html,body{margin:0;padding:0;width:${size}px;height:${size}px;background:${maskable ? TEAL : PAPER};}
  .frame{width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;background:${maskable ? TEAL : 'transparent'};}
  .mark{width:${inner}px;height:${inner}px;border-radius:${radius}px;background:${TEAL};
    display:flex;align-items:center;justify-content:center;}
  .k{font-family:Manrope,system-ui,sans-serif;font-weight:700;color:#fff;
    font-size:${fontSize}px;line-height:1;margin:0;padding:0;transform:translateY(-2%);}
</style></head><body>
<div class="frame"><div class="mark"><div class="k">K</div></div></div>
</body></html>`;
}

async function renderPng(page, size, opts, dest) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(markHtml(size, opts), { waitUntil: 'networkidle' });
  // Wait for Manrope
  await page.evaluate(async () => {
    try {
      await document.fonts.ready;
    } catch {
      /* ignore */
    }
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: dest, type: 'png', omitBackground: false });
  console.log('wrote', dest);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

await renderPng(page, 192, {}, join(outDir, 'icon-192.png'));
await renderPng(page, 512, {}, join(outDir, 'icon-512.png'));
await renderPng(page, 512, { maskable: true, letterScale: 0.42 }, join(outDir, 'icon-512-maskable.png'));
await renderPng(page, 180, {}, join(outDir, 'apple-touch-icon.png'));
await renderPng(page, 48, { letterScale: 0.58 }, join(root, 'public', 'favicon.png'));
await renderPng(page, 32, { letterScale: 0.6 }, join(outDir, 'favicon-32.png'));

// Also refresh assets/favicon.png used by Expo web.favicon
const assetsFav = join(root, 'assets', 'favicon.png');
if (existsSync(dirname(assetsFav))) {
  copyFileSync(join(root, 'public', 'favicon.png'), assetsFav);
  console.log('updated', assetsFav);
}

await browser.close();
console.log('PWA icons ready');
