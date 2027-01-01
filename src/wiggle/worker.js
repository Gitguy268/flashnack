// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Written 2026-12-30 for Flashnack. Off the main thread: finds the depth of a
// photo (Depth Anything V2 Small, Apache-2.0, run by onnxruntime-web, MIT) and
// makes its views (hidden strips are finished by Flashnack's own small network), or lines up the frames of a sideways slide.

import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { areaResize } from '../decode/resize.js';
import {
  MAX_SHIFT, normalise, refineDepth, splitLayers, paintPlate, renderView, defaultFocus, depthAt, fillBoxes, fillInput, addFill, crop, cropBox, quarterTurns,
} from './scene.js';
import { grey, alignTo, applyAlign } from './align.js';

ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

const DEPTH_SHORT_EDGE = 518;
let session = null;
let fill = null; // the fill network; false when it could not be loaded
let scene = null; // the last photo, ready to make views from
const depths = new Map(); // photo -> its small depth map (about 1 MB each), so another size does not need the model
const DEPTHS_KEPT = 50;

async function loadModel(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download the model (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0, parts = [];
  let got = 0;
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (total) onProgress(Math.min(1, got / total));
  }
  return ort.InferenceSession.create(new Uint8Array(await new Blob(parts).arrayBuffer()), { executionProviders: ['wasm'] });
}

/** Relative depth (near = high) of a linear picture; exposure is evened out first, so dark photos work too. */
async function findDepth(data, w, h) {
  const k = DEPTH_SHORT_EDGE / Math.min(w, h), side = (v) => Math.max(14, Math.min(1036, Math.round(v * k / 14) * 14));
  const dw = side(w), dh = side(h), n = dw * dh;
  let small;
  if (dw <= w && dh <= h) small = areaResize(data, w, h, 4, dw, dh);
  else {
    small = new Float32Array(n * 4);
    for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) { const p = (Math.floor((y + 0.5) * h / dh) * w + Math.floor((x + 0.5) * w / dw)) * 4; small.set(data.subarray(p, p + 4), (y * dw + x) * 4); }
  }
  const light = new Float32Array(n);
  for (let i = 0; i < n; i++) light[i] = Math.max(small[i * 4], small[i * 4 + 1], small[i * 4 + 2]);
  const gain = 0.9 / Math.max(1e-4, light.sort()[Math.floor(n * 0.97)]);
  const input = new Float32Array(3 * n), mean = [0.485, 0.456, 0.406], sd = [0.229, 0.224, 0.225];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) input[c * n + i] = (Math.min(1, Math.max(0, small[i * 4 + c] * gain)) ** (1 / 2.2) - mean[c]) / sd[c];
  const out = await session.run({ pixel_values: new ort.Tensor('float32', input, [1, 3, dh, dw]) });
  const t = Object.values(out)[0], d = Float32Array.from(t.data);
  t.dispose();
  return { d: normalise(d), w: dw, h: dh, gain };
}

/** Finish the painted strips with the fill network. The plain paint is a fair stand-in when the network is not there. */
async function finishPlate(rgba, plate, layers, gain, url) {
  if (fill === null) fill = await loadModel(url, () => {}).catch((e) => { console.warn('[flashnack] no fill network:', e); return false; });
  if (!fill) return;
  const painted = Float32Array.from(plate), alpha = Float32Array.from(layers.alpha); // every box sees the plain paint, not its neighbour's result
  for (const box of fillBoxes(layers)) {
    const x = fillInput(rgba, painted, layers, gain, box);
    const { y } = await fill.run({ x: new ort.Tensor('float32', x, [1, 14, box.h, box.w]) });
    addFill(plate, alpha, layers, gain, box, x, y.data);
    y.dispose();
  }
  layers.alpha = alpha;
}

const ops = {
  /** Work out the depth of a photo and keep it. key: names the photo; turns: quarter turns to put it upright. */
  async photo({ key, data, w, h, turns, model, fillModel }, post) {
    const p = quarterTurns(data, w, h, turns);
    let d = depths.get(key);
    if (!d) {
      session ||= await loadModel(model, (progress) => post({ progress }));
      post({ stage: 'depth' });
      d = await findDepth(p.data, p.w, p.h);
      depths.set(key, d);
      if (depths.size > DEPTHS_KEPT) depths.delete(depths.keys().next().value);
    }
    const depth = refineDepth(d.d, d.w, d.h, p.data, p.w, p.h);
    const layers = splitLayers(depth, p.w, p.h, MAX_SHIFT * p.w);
    const plate = paintPlate(p.data, layers);
    if (fillModel) await finishPlate(p.data, plate, layers, d.gain, fillModel);
    scene = { w: p.w, h: p.h, rgba: p.data, layers, plate, focus: defaultFocus(depth, p.w, p.h) };
    return {};
  },

  /** Views at the given lens positions (-1..1). strength 0..1, focus: point (0..1) that stays still, or null. */
  async views({ at, strength, focus }) {
    const { w, h, rgba, layers, plate } = scene, slide = strength * MAX_SHIFT * w;
    const f = focus ? depthAt(layers.depth, w, h, focus) : scene.focus;
    const views = at.map((v) => renderView(layers, rgba, plate, v * slide, f));
    const box = cropBox(w, h, { left: Math.max(...views.map((v) => v.left)), right: Math.min(...views.map((v) => v.right)) });
    return { views: views.map((v) => crop(v.data, w, box)), box: { ...box, w, h } };
  },

  /** Frames of a slide, lined up on the focus point. */
  async sweep({ frames, w, h, turns, focus }) {
    const up = frames.map((f) => quarterTurns(f, w, h, turns)), W = up[0].w, H = up[0].h, at = focus || { x: 0.5, y: 0.5 };
    const greys = up.map((f) => grey(f.data, W, H, 320, 1)), ref = greys.length >> 1;
    const out = up.map((f, i) => (i === ref ? f.data : applyAlign(f.data, W, H, alignTo(greys[ref], greys[i], at), at)));
    // Keep what every frame has: shrink around the centre until no edge touches an empty pixel.
    let k = 0;
    const empty = (m) => {
      const x0 = Math.round(W * m), x1 = W - 1 - x0, y0 = Math.round(H * m), y1 = H - 1 - y0;
      return out.some((d) => { for (let x = x0; x <= x1; x++) if (!d[(y0 * W + x) * 4 + 3] || !d[(y1 * W + x) * 4 + 3]) return true; for (let y = y0; y <= y1; y++) if (!d[(y * W + x0) * 4 + 3] || !d[(y * W + x1) * 4 + 3]) return true; return false; });
    };
    while (k < 0.3 && empty(k)) k += 0.005;
    const x0 = Math.round(W * k), y0 = Math.round(H * k), box = cropBox(W, H, { left: x0, right: W - 1 - x0, top: y0, bottom: H - 1 - y0 });
    return { views: out.map((d) => crop(d, W, box)), box: { ...box, w: W, h: H } };
  },
};

self.onmessage = async ({ data: msg }) => {
  const post = (m) => self.postMessage({ id: msg.id, ...m });
  try {
    const r = await ops[msg.op](msg, post);
    self.postMessage({ id: msg.id, ok: true, ...r }, (r.views || []).map((v) => v.buffer));
  } catch (e) { post({ ok: false, error: String(e?.message || e) }); }
};
