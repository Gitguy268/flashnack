// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Written 2026-12-30 for Flashnack. Saves a wiggle as MP4 (WebCodecs, muxed by
// mediabunny, MPL-2.0) or GIF (gifenc, MIT).

import { Output, Mp4OutputFormat, BufferTarget, CanvasSource, canEncodeVideo } from 'mediabunny';
import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import { FPS } from './wiggle.js';

const MIN_SECONDS = 4; // short loops are repeated, because players and apps do not all loop

/** Whether this browser can write H.264 at this size. */
export const canMp4 = (width, height) => canEncodeVideo('avc', { width, height, bitrate: 12e6 }).catch(() => false);

/** canvases: one per view. order: view numbers of one loop. hold: video frames per step (at 30 per second). */
export async function encodeMp4(canvases, order, hold) {
  const { width, height } = canvases[0];
  const canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d', { alpha: false });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec: 'avc', bitrate: Math.round(Math.max(6e6, width * height * FPS * 0.12)), keyFrameInterval: 1 });
  output.addVideoTrack(source, { frameRate: FPS });
  await output.start();
  const loops = Math.ceil((MIN_SECONDS * FPS) / (order.length * hold));
  for (let i = 0; i < loops * order.length * hold; i++) {
    if (i % hold === 0) g.drawImage(canvases[order[Math.floor(i / hold) % order.length]], 0, 0);
    await source.add(i / FPS, 1 / FPS);
  }
  await output.finalize();
  return new Uint8Array(output.target.buffer);
}

export function encodeGif(canvases, order, hold) {
  const { width, height } = canvases[0], gif = GIFEncoder();
  const frames = canvases.map((c) => {
    const { data } = c.getContext('2d').getImageData(0, 0, width, height), palette = quantize(data, 256);
    return { index: applyPalette(data, palette), palette };
  });
  // Browsers slow a GIF down when a step is shorter than 20 ms; 30 steps a second is the fastest here.
  for (const v of order) gif.writeFrame(frames[v].index, width, height, { palette: frames[v].palette, delay: Math.round((hold * 1000) / FPS) });
  gif.finish();
  return gif.bytes();
}
