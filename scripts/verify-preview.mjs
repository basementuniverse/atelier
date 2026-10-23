#!/usr/bin/env node
/**
 * Open an exported preview page in headless Chromium and check that the
 * content list loads through content-manager → texture-atlas → sprite.
 *
 *   npm i -D playwright && npx playwright install chromium   (once)
 *   node scripts/verify-preview.mjs path/to/art/exports/hero/hero.preview.html [screenshot.png]
 */
import path from 'node:path';

const [file, shot] = process.argv.slice(2);
if (!file) {
  console.error('Usage: node scripts/verify-preview.mjs <preview.html> [screenshot.png]');
  process.exit(2);
}

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error('This script needs Playwright: npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
);
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const logs = [];
page.on('console', m => m.type() === 'error' && logs.push(m.text()));
page.on('pageerror', e => logs.push(e.message));
await page.goto('file://' + path.resolve(file));
await page.waitForFunction(
  () => window.__atelierPreview && (window.__atelierPreview.ok || window.__atelierPreview.error),
  null,
  { timeout: 15000 }
);
await page.waitForTimeout(500);
const result = await page.evaluate(() => window.__atelierPreview);
if (shot) await page.screenshot({ path: shot, fullPage: true });
await browser.close();

if (!result.ok) {
  console.error('Preview failed:', result.error, logs);
  process.exit(1);
}
console.log(`OK — ${result.sprites} sprite(s) loaded and playing${logs.length ? `; console errors: ${logs.join(' | ')}` : ''}`);
