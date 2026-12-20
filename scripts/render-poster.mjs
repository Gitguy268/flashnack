// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Written 2026-12-20 for Flashnack. Renders public/one35-poster.webp: the start
// screen's ONE35 V2 in its hero pose, path traced until it converges, in the
// default colourway. Needs a GPU, so run it on a desktop, not in CI:
//   npm run dev   (in another terminal)
//   node scripts/render-poster.mjs [http://localhost:5291/]
// Re-run it whenever the model, its materials, the light or the hero pose change.

import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const url = process.argv[2] || 'http://localhost:5291/';
const browser = await chromium.launch({ args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
await page.addInitScript(() => localStorage.setItem('flashnack.colourway', JSON.stringify('black-yellow')));
await page.goto(url);
await page.waitForFunction(() => window.flashnack?.S?.cam3dMini, null, { timeout: 60_000 });
const mini = await page.evaluate(() => {
  const m = window.flashnack.S.cam3dMini;
  m.setColourway('black-yellow'); // wakes it from under the old poster
  return m.pathTracing();
});
if (!mini) throw new Error('No path tracing in this browser: the poster needs a real GPU.');
await page.waitForFunction(() => window.flashnack.S.cam3dMini.converged(), null, { timeout: 120_000, polling: 250 });
await page.addStyleTag({ content: '.cam3d-mini { border-radius: 0 !important; }' }); // square corners: the page rounds them
// Clip inside the canvas to whole pixels: its box can sit on a half pixel.
const b = await page.locator('#cam3d-mini canvas').boundingBox();
const x = Math.ceil(b.x), y = Math.ceil(b.y);
const png = await page.screenshot({ clip: { x, y, width: Math.floor(b.x + b.width) - x, height: Math.floor(b.y + b.height) - y } });
// Encode WebP in the page, so no image tools are needed here.
const webp = await page.evaluate(async (b64) => {
  const img = new Image();
  img.src = `data:image/png;base64,${b64}`;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext('2d').drawImage(img, 0, 0);
  return c.toDataURL('image/webp', 0.86).split(',')[1];
}, png.toString('base64'));
writeFileSync(new URL('../public/one35-poster.webp', import.meta.url), Buffer.from(webp, 'base64'));
console.log(`public/one35-poster.webp: ${(webp.length * 0.75 / 1024).toFixed(0)} KB`);
await browser.close();
