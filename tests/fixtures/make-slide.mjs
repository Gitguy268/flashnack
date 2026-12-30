// A Y4M film for Chromium's fake camera: the camera slides sideways past a wall
// with a nearer box, there and back.
import { openSync, writeSync, closeSync } from 'node:fs';

export function makeSlide(path, { w = 320, h = 240, seconds = 8, fps = 30 } = {}) {
  const f = openSync(path, 'w'), n = seconds * fps, chroma = Buffer.alloc((w / 2) * (h / 2) * 2, 128);
  const wave = (x, y) => 120 + 45 * Math.sin(x * 0.21 + 1.3 * Math.sin(y * 0.13)) + 45 * Math.sin(y * 0.19 + 1.7 * Math.sin(x * 0.09));
  writeSync(f, `YUV4MPEG2 W${w} H${h} F${fps}:1 Ip A1:1 C420jpeg\n`);
  for (let i = 0; i < n; i++) {
    const t = i < n / 2 ? i / (n / 2) : 2 - i / (n / 2), wall = t * 60, box = t * 100, y8 = Buffer.alloc(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const inBox = Math.abs(x + box - w / 2 - 50) < 55 && Math.abs(y - h / 2) < 60;
      y8[y * w + x] = inBox ? wave((x + box) * 1.6 + 700, y * 1.4) : wave(x + wall, y) * 0.6;
    }
    writeSync(f, 'FRAME\n'); writeSync(f, y8); writeSync(f, chroma);
  }
  closeSync(f);
}
