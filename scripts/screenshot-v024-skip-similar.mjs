import { chromium } from 'playwright';
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.KADALAS_URL || 'http://127.0.0.1:43123';
const OUT = '/opt/cursor/artifacts';
const DOCS = path.join(process.cwd(), 'docs/screenshots');
mkdirSync(OUT, { recursive: true });
mkdirSync(DOCS, { recursive: true });

async function signIn(page) {
  await page.goto(`${BASE}/sign-in?t=${Date.now()}`, { waitUntil: 'networkidle', timeout: 120_000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle' });
  const mock = page.getByText('Continue with mock Google');
  await mock.waitFor({ timeout: 30_000 });
  await mock.click();
  await page.waitForTimeout(2500);
}

async function seedReview(page) {
  await page.goto(`${BASE}/(tabs)/review`, { waitUntil: 'networkidle' });
  const seed = page.getByText(/Load demo review list/i);
  if (await seed.isVisible({ timeout: 4000 }).catch(() => false)) {
    await seed.click();
    await page.waitForTimeout(800);
  }
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await signIn(page);
await seedReview(page);

// --- Skip similar menu ---
const trigger = page.locator('[data-testid^="skip-similar-trigger-"]').first();
await trigger.waitFor({ timeout: 15_000 });
await trigger.click();
await page.getByText('Skip similar').first().waitFor({ timeout: 5000 });
await page.waitForTimeout(400);
const menuPath = `${OUT}/v0.2.4-skip-similar-menu.png`;
await page.screenshot({ path: menuPath, fullPage: false });
console.log('wrote', menuPath);

const confirm = page.getByTestId('skip-similar-confirm');
if (await confirm.isVisible().catch(() => false)) {
  await confirm.click();
  await page.waitForTimeout(800);
}

// --- Settings Skip rules ---
await page.goto(`${BASE}/(tabs)/settings`, { waitUntil: 'networkidle' });
await page.getByTestId('settings-skip-rules').waitFor({ timeout: 15_000 });
await page.waitForTimeout(500);
const rulesPath = `${OUT}/v0.2.4-skip-rules-settings.png`;
await page.screenshot({ path: rulesPath, fullPage: false });
console.log('wrote', rulesPath);

// --- Scan page: cursor + skipped remembered ---
await page.goto(`${BASE}/(tabs)/scan`, { waitUntil: 'networkidle' });
await page.getByTestId('scan-cursor-info').waitFor({ timeout: 15_000 });
await page.getByTestId('scan-skipped-remembered').waitFor({ timeout: 5000 });
await page.waitForTimeout(500);
const scanPath = `${OUT}/v0.2.4-scan-cursor.png`;
await page.screenshot({ path: scanPath, fullPage: false });
console.log('wrote', scanPath);

for (const [src, name] of [
  [menuPath, 'screenshot-skip-similar-menu.png'],
  [rulesPath, 'screenshot-skip-rules.png'],
  [scanPath, 'screenshot-scan-cursor.png'],
]) {
  copyFileSync(src, path.join(DOCS, name));
  console.log('copied', name);
}

await browser.close();
