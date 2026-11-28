import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.KADALAS_URL || 'http://127.0.0.1:43123';
const OUT = '/opt/cursor/artifacts';
mkdirSync(OUT, { recursive: true });

async function signIn(page) {
  await page.goto(`${BASE}/?pwa=1`, { waitUntil: 'networkidle', timeout: 120_000 });
  await page.evaluate(() => {
    localStorage.setItem('kadalas_force_pwa_ui', '1');
    localStorage.removeItem('kadalas_pwa_install_banner_dismissed');
  });
  const mock = page.getByRole('button', { name: /Continue with mock Google/i });
  if (await mock.isVisible({ timeout: 10000 }).catch(() => false)) await mock.click();
  await page.waitForTimeout(2500);
  await page.goto(`${BASE}/?pwa=1`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
}

const browser = await chromium.launch({ headless: true });

// Desktop — sidebar Install app + home banner
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await signIn(page);
  await page.screenshot({ path: `${OUT}/v0.2.3-desktop-install-home.png`, fullPage: false });
  console.log('wrote desktop home');
  await page.close();
}

// Mobile — settings Install + home banner
{
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  await signIn(page);
  await page.screenshot({ path: `${OUT}/v0.2.3-mobile-install-banner.png`, fullPage: false });
  await page.goto(`${BASE}/(tabs)/settings?pwa=1`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${OUT}/v0.2.3-mobile-settings-install.png`, fullPage: false });
  console.log('wrote mobile');
  await page.close();
}

await browser.close();
