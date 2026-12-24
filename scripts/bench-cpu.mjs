// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Times the CPU renderer on a synthetic photo at the app's working size, taking
// turns between JavaScript and WebAssembly so both meet the same conditions.
//
//   npm run bench:cpu -- [look=disposable] [runs=4]
import { readFileSync } from 'node:fs';
import { CpuBackend } from '../src/cpu/backend.js';
import { loadKernels } from '../src/cpu/kernels.js';
import { vibeConfigFor, defaultAdjustments, WORKING_LONG_EDGE } from '../src/config.js';

const look = process.argv[2] || 'disposable', runs = Number(process.argv[3] || 4);
const w = WORKING_LONG_EDGE, h = 1544;
let seed = 1;
const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const noise = (n) => { const d = new Float32Array(n * 4); for (let i = 0; i < d.length; i++) d[i] = rand(); return d; };

// A soft gradient with a few bright lights and sensor-like noise, linear ACEScg.
const data = new Float32Array(w * h * 4);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const i = (y * w + x) * 4, light = (x % 500) < 12 && (y % 400) < 12 ? 6 : 0;
  for (let c = 0; c < 3; c++) data[i + c] = 0.02 + (0.15 * (c + 1) * x) / w / 3 + (0.1 * y) / h + light + 0.01 * rand();
  data[i + 3] = 1;
}

const b = new CpuBackend();
const kernels = await loadKernels(readFileSync(new URL('../src/cpu/kernels.wasm', import.meta.url)));
const vibe = vibeConfigFor(look);
const table = readFileSync(new URL(`../public/luts/${vibe.lut}.bin`, import.meta.url));
b.setLut(vibe.lut, new Uint16Array(table.buffer, table.byteOffset, table.length / 2), Math.round(Math.cbrt(table.length / 6)));
b.setGrainTiles([1, 2, 3, 4].map(() => ({ data: noise(256 * 256), w: 256, h: 256 })));

// Time only the stages the render calls directly, not the helpers inside them.
const stages = ['halation', 'gainStage', 'vignette', 'bloom', 'cnr', 'encode', 'lutStage', 'tone', 'ca', 'edgeSoftness', 'blur', 'grainLayer', 'grain', 'sharpen', 'finish'];
const times = { js: {}, wasm: {} };
let depth = 0, mode;
for (const s of stages) {
  const fn = b[s].bind(b);
  b[s] = (...a) => {
    const t = performance.now();
    depth++;
    try { return fn(...a); } finally { if (--depth === 0) (times[mode][s] ||= []).push(performance.now() - t); }
  };
}

for (let r = 0; r < runs; r++) for (mode of r % 2 ? ['wasm', 'js'] : ['js', 'wasm']) {
  b.kernels = mode === 'wasm' ? kernels : null;
  const img = { develop: { data, w, h } }, t = performance.now();
  b.bake(img, vibe, 0);
  b.render(img, vibe, defaultAdjustments(), { lutId: vibe.lut, seed: 1 });
  (times[mode]['full render'] ||= []).push(performance.now() - t);
}

const first = (m) => times[m]['full render'][0];
const firstRuns = `first render: ${first('js').toFixed(0)} ms in JavaScript, ${first('wasm').toFixed(0)} ms in WebAssembly`;
const median = (a) => { const s = a.toSorted((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const cell = (a) => `${median(a).toFixed(0)} (${Math.min(...a).toFixed(0)})`.padStart(16);
console.log(`${look}, ${w} x ${h}, ${runs} runs each: median (fastest) in ms\n${''.padEnd(14)}${'JavaScript'.padStart(16)}${'WebAssembly'.padStart(16)}`);
for (const [s, a] of Object.entries(times.js).sort((x, y) => median(y[1]) - median(x[1]))) {
  console.log(`${s.padEnd(14)}${cell(a)}${cell(times.wasm[s])}  ${(median(a) / median(times.wasm[s])).toFixed(1)}x`);
}
console.log(firstRuns);
