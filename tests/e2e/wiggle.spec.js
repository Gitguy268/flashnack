import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import config from '../../playwright.config.js';
import { makeSlide } from '../fixtures/make-slide.mjs';

const film = join(mkdtempSync(join(tmpdir(), 'flashnack-slide-')), 'slide.y4m');
makeSlide(film);
test.use({ launchOptions: { args: [...config.use.launchOptions.args, `--use-file-for-fake-video-capture=${film}`] } });

test.setTimeout(480_000); // CI has two slow cores and no graphics card

async function open(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.waitForFunction(() => window.flashnack, null, { timeout: 30_000 });
  return errors;
}
async function samples(page) {
  await page.locator('#try-samples').click();
  await page.waitForFunction(() => window.flashnack.S.photos.length === 2 && window.flashnack.S.photos.every((p) => p.status === 'ready'), null, { timeout: 60_000 });
}
const wiggling = (page) => page.waitForFunction(() => window.flashnack.wiggle.active && !document.getElementById('note').textContent, null, { timeout: 240_000 });
async function save(page) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 150_000 }), page.locator('#export').click()]);
  return { name: dl.suggestedFilename(), bytes: readFileSync(await dl.path()) };
}
const isMp4 = (b) => b.subarray(4, 8).toString() === 'ftyp';
/** Pictures in a GIF: whole graphic control blocks with an image after them (the start alone also turns up in picture data). */
const gifFrames = (b) => { let n = 0; for (let i = 0; i < b.length - 8; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 4 && b[i + 7] === 0 && b[i + 8] === 0x2c) n++; return n; };

test('one photo: wiggle, change it, save a zip with a GIF and a JPEG', async ({ page }) => {
  const errors = await open(page);
  await samples(page);
  await page.locator('#wiggle').click();
  await expect(page.locator('#wiggle-panel')).toBeVisible();
  await wiggling(page);
  // It moves: the picture on screen changes by itself.
  const shot = () => page.locator('#view').screenshot().then((b) => b.toString('base64'));
  const seen = new Set();
  for (let i = 0; i < 6; i++) { seen.add(await shot()); await page.waitForTimeout(70); }
  expect(seen.size).toBeGreaterThan(1);
  await page.locator('#wiggle-play').click();
  await expect(page.locator('#wiggle-play')).toHaveText('Play');
  await page.waitForTimeout(200);
  expect(await shot()).toBe(await shot());

  await page.locator('#wiggle-focus').click();
  await page.locator('#view').click({ position: { x: 300, y: 200 } });
  const focus = await page.evaluate(() => window.flashnack.S.photos[0].wiggle.focus);
  expect(focus.x).toBeGreaterThan(0); expect(focus.x).toBeLessThan(1);
  await page.keyboard.press('3');
  await wiggling(page);

  await page.locator('#wiggle-format').selectOption('gif');
  const { name, bytes } = await save(page);
  expect(name).toMatch(/\.zip$/);
  const zip = unzipSync(new Uint8Array(bytes)), names = Object.keys(zip).sort();
  expect(names).toEqual(['snow-field_jpg_rf_wiggle.gif', 'viaduct_jpg_rf.jpg']);
  expect(gifFrames(Buffer.from(zip[names[0]]))).toBe(6);

  // Off again: the ordinary photo is back.
  await page.locator('#wiggle').click();
  await page.waitForFunction(() => !window.flashnack.wiggle.active);
  await expect(page.locator('#wiggle-panel')).toBeHidden();
  expect(errors).toEqual([]);
});

test('works offline once it has been used', async ({ page, context }) => {
  await open(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 60_000 });
  await samples(page);
  await page.locator('#wiggle').click();
  await wiggling(page);
  await page.waitForFunction(async () => (await (await caches.open('flashnack-wiggle-v1')).keys()).length === 2, null, { timeout: 30_000 });
  await context.setOffline(true);
  await open(page);
  await samples(page);
  await page.locator('#wiggle').click();
  await wiggling(page);
});

test('camera mode: a sideways slide becomes one 3D photo', async ({ page }) => {
  const errors = await open(page);
  await page.locator('#shoot').click();
  await page.waitForFunction(() => document.querySelector('.sh-finder video')?.videoWidth > 0);
  await page.locator('.sh-3d').click();
  await page.locator('.sh-shutter').click();
  await expect(page.locator('.sh-lcd-num')).toHaveText('26', { timeout: 30_000 });
  await page.locator('.sh-done').click();
  await page.waitForFunction(() => window.flashnack.S.photos.length === 1 && window.flashnack.S.photos[0].views?.length === 8);
  await wiggling(page);
  // The camera really moved, so there is no made-up depth to set.
  await expect(page.locator('#s-strength')).toBeHidden();
  // Whichever the browser can write: MP4 where it has an H.264 encoder, else a GIF.
  const { name, bytes } = await save(page);
  if (name.endsWith('.mp4')) expect(isMp4(bytes)).toBe(true); else expect(gifFrames(bytes)).toBe(6);
  expect(name).toMatch(/_wiggle\.(mp4|gif)$/);
  expect(errors).toEqual([]);
});
