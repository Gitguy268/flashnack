// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Written 2026-12-30 for Flashnack. Wiggle: a photo that rocks between the views
// of a four-lens camera. The views are made on the linear develop, so each one
// goes through the look on its own, with its own grain, as in a real camera.

import { areaResize, fitLongEdge } from '../decode/resize.js';

export const FPS = 30;
const SCREEN_EDGE = 1600, EXPORT_EDGE = 2160, GIF_EDGE = 1080;
const modelUrl = (name) => new URL(`${import.meta.env.BASE_URL}wiggle/${name}.onnx`, document.baseURI).href;

export const defaultWiggle = () => ({ on: false, strength: 50, speed: 1.7, motion: 'lenses', focus: null });

/** Lens positions (-1..1), and the order that plays them back and forth. */
export function motionPlan(motion, sweep) {
  const n = motion === 'smooth' ? 8 : 4;
  const at = Array.from({ length: n }, (_, i) => (n === 4 ? -1 + (2 * i) / 3 : -Math.cos((Math.PI * i) / (n - 1))));
  // A slide has 8 real frames; the four lenses are spread over them.
  const pick = sweep && n === 4 ? [0, 2, 5, 7] : at.map((_, i) => i);
  return { at, pick, order: [...at.keys(), ...[...at.keys()].slice(1, -1).reverse()] };
}
/** Video frames each step stays on screen, for `speed` loops a second. */
export const holdFor = (speed, steps) => Math.max(1, Math.round(FPS / (speed * steps)));

/** hooks: { engine, getFull(photo), onFrame(frame), onStatus(text) } */
export function createWiggle({ engine, getFull, onFrame, onStatus }) {
  let worker = null, nextId = 1, chain = Promise.resolve();
  const pending = new Map();
  let sceneKey = '';                    // what the worker holds
  let frames = [], images = [];         // drawn views on screen, and their engine images
  let plan = null, box = null, step = 0, timer = 0, seq = 0, playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let made = null;                      // the undrawn views on screen: { key, views, box }

  function call(msg, transfer = []) {
    if (!worker) {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        const p = pending.get(data.id);
        if (!p) return;
        if (data.progress != null) { onStatus(`Downloading the depth model, only this once: ${Math.round(data.progress * 100)}%`); return; }
        if (data.stage) { onStatus('Working out the depth…'); return; }
        pending.delete(data.id);
        data.ok ? p.resolve(data) : p.reject(new Error(data.error));
      };
      worker.onerror = (e) => {
        for (const p of pending.values()) p.reject(new Error(e.message || 'Wiggle could not start'));
        pending.clear(); worker.terminate(); worker = null; sceneKey = '';
      };
    }
    const id = nextId++;
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); worker.postMessage({ ...msg, id }, transfer); });
  }
  /** One job at a time: the worker holds a single photo. */
  const queued = (job) => { const r = chain.then(job); chain = r.catch(() => {}); return r; };

  const sized = (dev, edge) => {
    const [w, h] = fitLongEdge(dev.width, dev.height, edge);
    return { w, h, data: w === dev.width ? dev.data.slice() : areaResize(dev.data, dev.width, dev.height, 4, w, h) };
  };

  /** The undrawn views of a photo at a size. */
  function makeViews(p, edge) {
    const { strength, focus, motion } = p.wiggle, turns = ((p.adj.rotation / 90) % 4 + 4) % 4, { at, pick } = motionPlan(motion, !!p.views);
    return queued(async () => {
      if (p.views) {
        const devs = [];
        for (const f of pick.map((i) => p.views[i])) devs.push(sized(await engine.develop({ kind: 'image', buffer: await f.arrayBuffer() }), edge));
        onStatus('Lining up the frames…');
        return call({ op: 'sweep', frames: devs.map((d) => d.data), w: devs[0].w, h: devs[0].h, turns, focus }, devs.map((d) => d.data.buffer));
      }
      const key = `${p.id}/${turns}/${edge}`;
      // The fill network takes seconds, so only exports get it.
      if (sceneKey !== key) {
        const dev = sized(await getFull(p), edge);
        sceneKey = '';
        await call({ op: 'photo', key: `${p.id}/${turns}`, ...dev, turns, model: modelUrl('depth-anything-v2-small-int8'), fillModel: edge !== SCREEN_EDGE && modelUrl('fill-v2') }, [dev.data.buffer]);
        sceneKey = key;
      }
      return call({ op: 'views', at, strength: strength / 100, focus });
    });
  }

  const drawView = (img, p, look, i, plain) => engine.draw(img, look, { ...p.adj, rotation: 0 }, { isV1: p.isV1, seed: p.seed + i, plain });
  const loadView = async (img, p, data, size) => { img.isJpeg = p.isJpeg; await engine.setImage(img, { data, width: size.width, height: size.height }); };

  function tick() {
    clearTimeout(timer);
    if (!frames.length) return;
    onFrame(frames[plan.order[step % plan.order.length]]);
    if (playing) timer = setTimeout(() => { step++; tick(); }, (holdFor(current.wiggle.speed, plan.order.length) * 1000) / FPS);
  }

  let current = null;
  const api = {
    get playing() { return playing; },
    get active() { return frames.length > 0; },
    setPlaying(on) { playing = on; tick(); },

    /** Show photo p as a wiggle. Remakes only what changed since the last call. */
    async show(p, look, plain) {
      const mine = ++seq, w = p.wiggle;
      const key = JSON.stringify([p.id, p.adj.rotation, p.views ? 0 : w.strength, w.focus, w.motion]);
      if (made?.key !== key) {
        const r = await makeViews(p, SCREEN_EDGE);
        if (mine !== seq) return;
        while (images.length > r.views.length) engine.dropImage(images.pop());
        for (let i = 0; i < r.views.length; i++) await loadView(images[i] ||= {}, p, r.views[i], r.box);
        made = { key, box: r.box };
        if (mine !== seq) return;
      }
      const drawn = [];
      for (let i = 0; i < images.length; i++) {
        if (mine !== seq) break;
        if (engine.cpu) onStatus(`Rendering view ${i + 1} of ${images.length}…`);
        drawn.push(await drawView(images[i], p, look, i, plain));
      }
      if (mine !== seq) { drawn.forEach((f) => engine.release(f)); return; }
      const old = frames;
      frames = drawn; plan = motionPlan(w.motion, !!p.views); box = made.box; current = p;
      onStatus('');
      tick();
      old.forEach((f) => engine.release(f));
    },

    stop() {
      seq++;
      clearTimeout(timer);
      frames.forEach((f) => engine.release(f));
      images.forEach((i) => engine.dropImage(i));
      frames = []; images = []; made = null; current = null;
    },

    /** A point on the shown picture (0..1) as a point on the whole photo. */
    toPhoto: ({ x, y }) => ({ x: (box.left + x * box.width) / box.w, y: (box.top + y * box.height) / box.h }),

    /** Encode photo p. format: 'mp4' | 'gif'. Returns { bytes, ext }; ext is gif when this browser cannot write MP4. */
    async encode(p, look, format) {
      const { canMp4, encodeMp4, encodeGif } = await import('./export.js');
      const run = async (edge) => {
        const r = await makeViews(p, edge), img = {}, out = [];
        try {
          for (let i = 0; i < r.views.length; i++) {
            await loadView(img, p, r.views[i], r.box);
            const f = await drawView(img, p, look, i, false), px = await engine.pixels(f);
            const c = new OffscreenCanvas(f.w, f.h);
            c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer, px.byteOffset, px.byteLength), f.w, f.h), 0, 0);
            engine.release(f);
            out.push(c);
          }
        } finally { engine.dropImage(img); }
        return out;
      };
      const { order } = motionPlan(p.wiggle.motion, !!p.views), hold = holdFor(p.wiggle.speed, order.length);
      if (format === 'mp4') {
        const c = await run(EXPORT_EDGE);
        if (await canMp4(c[0].width, c[0].height)) return { bytes: await encodeMp4(c, order, hold), ext: 'mp4' };
      }
      return { bytes: encodeGif(await run(GIF_EDGE), order, hold), ext: 'gif' };
    },
  };
  return api;
}
