import { describe, expect, it } from 'vitest';
import { MAX_SHIFT, addFill, crop, cropBox, fillBoxes, fillInput, paintPlate, quarterTurns, refineDepth, renderView, splitLayers } from '../../src/wiggle/scene.js';
import { alignTo, applyAlign, grey, pickFrames } from '../../src/wiggle/align.js';
import { holdFor, motionPlan } from '../../src/wiggle/wiggle.js';
import { uniqueNames, wiggleName } from '../../src/library.js';

// Smooth random texture, the same everywhere it is sampled, so a slide can be known exactly.
const wave = (x, y) => 0.5 + 0.16 * Math.sin(x * 0.31 + 1.3 * Math.sin(y * 0.17)) + 0.16 * Math.sin(y * 0.23 + 1.7 * Math.sin(x * 0.11)) + 0.1 * Math.sin((x + y) * 0.071);
const picture = (w, h, f) => { const d = new Float32Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = f(x, y); d.set([v, v * 0.9, v * 0.8, 1], (y * w + x) * 4); } return d; };

const W = 240, H = 120;
const inBox = (x, y) => x >= 90 && x < 150 && y >= 30 && y < 100;
/** A bright box (depth 1) in front of a dark wall (depth 0). */
function boxScene() {
  const rgba = picture(W, H, (x, y) => (inBox(x, y) ? 0.9 : 0.2));
  const depth = Float32Array.from({ length: W * H }, (_, i) => (inBox(i % W, Math.floor(i / W)) ? 1 : 0));
  const layers = splitLayers(depth, W, H, MAX_SHIFT * W);
  return { rgba, layers, plate: paintPlate(rgba, layers) };
}
const row = (view, y) => Array.from({ length: W }, (_, x) => view.data[(y * W + x) * 4]);
const middle = (r) => { const on = r.flatMap((v, x) => (v > 0.55 ? [x] : [])); return (on[0] + on.at(-1)) / 2; };

describe('views from one photo', () => {
  const { rgba, layers, plate } = boxScene();
  it('gives the photo back when nothing slides', () => {
    const v = renderView(layers, rgba, plate, 0, 0.5);
    let worst = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!layers.label[y * W + x]) worst = Math.max(worst, Math.abs(v.data[(y * W + x) * 4] - rgba[(y * W + x) * 4]));
    expect(worst).toBeLessThan(1e-6);
  });
  it('keeps the focus still, and moves nearer and farther things apart', () => {
    const at = (slide, focus) => middle(row(renderView(layers, rgba, plate, slide, focus), 60));
    expect(Math.abs(at(9, 1) - at(-9, 1))).toBeLessThan(0.6);
    expect(at(9, 0) - at(-9, 0)).toBeCloseTo(-18, 0);
  });
  it('paints what was hidden with the wall, never with the box', () => {
    for (const slide of [-9, 9]) {
      const v = renderView(layers, rgba, plate, slide, 1);
      for (let y = 40; y < 90; y++) for (let x = v.left; x <= v.right; x++) {
        if (x > 85 && x < 155) continue;
        expect(v.data[(y * W + x) * 4]).toBeCloseTo(0.2, 2);
      }
      expect(v.data.filter((_, i) => i % 4 === 3).every((a) => a === 1)).toBe(true);
    }
  });
  it('takes the network’s strip colours and outline, at any exposure, and leaves the rest alone', () => {
    for (const gain of [1, 2]) {
      const same = Float32Array.from(plate), black = Float32Array.from(plate), keep = Float32Array.from(layers.alpha), none = Float32Array.from(layers.alpha);
      for (const box of fillBoxes(layers)) {
        expect(box.w % 16 + box.h % 16).toBe(0);
        const n = box.w * box.h, x = fillInput(rgba, plate, layers, gain, box), y = new Float32Array(4 * n);
        addFill(black, none, layers, gain, box, x, y);
        y.set(x.subarray(3 * n, 6 * n)); y.set(x.subarray(13 * n), 3 * n);
        addFill(same, keep, layers, gain, box, x, y);
      }
      expect(same).toEqual(plate); expect(keep).toEqual(layers.alpha);
      for (let i = 0; i < W * H; i++) { expect(black[i * 4]).toBeCloseTo(layers.label[i] === 1 ? 0 : plate[i * 4], 5); expect(none[i]).toBe(layers.label[i] ? 0 : layers.alpha[i]); }
    }
  });
  it('gives rows that disagree about the depth behind an edge one answer', () => {
    const w = 1200, h = 300, d = Float32Array.from({ length: w * h }, (_, i) => { const x = i % w, y = Math.floor(i / w); return x >= 500 && x < 700 ? 1 : y % 50 === 0 ? 0.5 : 0.1; });
    const l = splitLayers(d, w, h, MAX_SHIFT * w), seen = l.plateDepth.filter((_, i) => l.label[i] === 1);
    expect(seen.length).toBeGreaterThan(1000); expect(Math.max(...seen)).toBeLessThan(0.11);
  });
  it('joins the narrow depth steps of a blurred outline to their object, and keeps wide steps', () => {
    const w = 1280, h = 12, step = (x) => (x < 400 ? 0 : x < 403 ? 0.1 : x < 406 ? 0.3 : x < 409 ? 0.6 : x < 800 ? 1 : x < 803 ? 0.7 : x < 806 ? 0.4 : x < 1000 ? 0 : x < 1060 ? 0.5 : x < 1120 ? 0.75 : 0);
    const l = splitLayers(Float32Array.from({ length: w * h }, (_, i) => step(i % w)), w, h, MAX_SHIFT * w);
    expect([...new Set(l.depth)].sort()).toEqual([0, 0.5, 0.75, 1]);
  });
  it('puts soft depth edges on the photo’s own edges', () => {
    const sw = 60, sh = 30, small = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) small[y * sw + x] = Math.min(1, Math.max(0, (x - 21) / 3)) * Math.min(1, Math.max(0, (38.5 - x) / 3));
    const d = refineDepth(small, sw, sh, picture(W, H, (x) => (x >= 90 && x < 150 ? 0.9 : 0.2)), W, H);
    const r = d.subarray(60 * W, 61 * W);
    expect(r[86]).toBeLessThan(0.4); expect(r[94]).toBeGreaterThan(0.6);
  });
});

describe('cropping and turning', () => {
  it('keeps the shape and gives even sizes', () => {
    const b = cropBox(300, 200, { left: 7, right: 280 });
    expect(b.width % 2 + b.height % 2).toBe(0);
    expect(b.width / b.height).toBeCloseTo(1.5, 1);
    expect(b.left).toBeGreaterThanOrEqual(7); expect(b.left + b.width).toBeLessThanOrEqual(281);
    expect(crop(new Float32Array(300 * 200 * 4), 300, b)).toHaveLength(b.width * b.height * 4);
  });
  it('turns four times back to the start', () => {
    const src = picture(5, 3, (x, y) => x + y * 10);
    let p = { data: src, w: 5, h: 3 };
    p = quarterTurns(p.data, p.w, p.h, 1);
    expect([p.w, p.h, p.data[0]]).toEqual([3, 5, 20]); // the bottom left corner comes on top
    p = quarterTurns(p.data, p.w, p.h, 2); p = quarterTurns(p.data, p.w, p.h, 1);
    expect(p.data).toEqual(src);
  });
});

describe('sliding the camera', () => {
  const w = 320, h = 200;
  // The wall slides by s, a nearer patch in the middle by 1.6 s.
  const shot = (s, dy = 0) => picture(w, h, (x, y) => (Math.abs(x + 1.6 * s - 160) < 50 && Math.abs(y - 100) < 45 ? wave((x + 1.6 * s) * 1.7 + 900, y + dy) : wave(x + s, y + dy)));
  const g = (d) => grey(d, w, h, 320, 1);
  it('picks evenly spaced frames, also when the hand starts late', () => {
    const at = [0, 0, 0, 0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40], { picks } = pickFrames(at.map((s) => g(shot(s))), 5);
    expect([at[picks[0]], at[picks[4]]]).toEqual([0, 40]);
    for (let i = 1; i < picks.length; i++) expect(at[picks[i]] - at[picks[i - 1]]).toBeGreaterThanOrEqual(6);
  });
  it('says what went wrong', () => {
    expect(pickFrames(Array.from({ length: 10 }, () => g(shot(0))), 4).problem).toMatch(/Too little/);
    expect(pickFrames(Array.from({ length: 10 }, (_, i) => g(shot(0, i * 4))), 4).problem).toMatch(/sideways/);
  });
  it('pins the subject to within a pixel, with shake and a small turn undone', () => {
    const angle = 0.02, f = { x: 0.5, y: 0.5 }, a = shot(0), moved = shot(6);
    const b = applyAlign(moved, w, h, { dx: 0, dy: 3 / w, angle: -angle }, f); // turned and shaken
    const m = alignTo(g(a), g(b), f), back = applyAlign(b, w, h, m, f);
    expect(Math.abs(m.angle - angle)).toBeLessThan(0.006);
    const left = alignTo(g(a), g(back), f);
    expect(Math.abs(left.dx * w)).toBeLessThan(1); expect(Math.abs(left.dy * w)).toBeLessThan(1);
  });
});

describe('playing and saving', () => {
  it('plays there and back without showing an end twice', () => {
    expect(motionPlan('lenses').order).toEqual([0, 1, 2, 3, 2, 1]);
    expect(motionPlan('smooth').order).toHaveLength(14);
    expect(motionPlan('lenses', true).pick).toEqual([0, 2, 5, 7]);
    expect(holdFor(1.7, 6)).toBe(3);
    expect(holdFor(3, 14)).toBe(1);
  });
  it('names wiggles', () => {
    expect(uniqueNames(['a.jpg', 'a.jpg'])).toEqual(['a.jpg', 'a-2.jpg']);
    expect(wiggleName('a-2.jpg', 'mp4')).toBe('a-2_wiggle.mp4');
  });
});
