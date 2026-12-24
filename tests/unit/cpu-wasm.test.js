import { readFileSync } from 'node:fs';
import { beforeAll, describe, it, expect } from 'vitest';
import { CpuBackend } from '../../src/cpu/backend.js';
import { loadKernels } from '../../src/cpu/kernels.js';
import { gaussKernel, expKernel } from '../../src/gpu/kernels.js';

const js = new CpuBackend(), wasm = new CpuBackend();
let kernels;
beforeAll(async () => {
  kernels = await loadKernels(readFileSync(new URL('../../src/cpu/kernels.wasm', import.meta.url)));
  wasm.kernels = kernels;
});

// Dark noise, a gradient and bright lights, like a developed photo. Fixed seed.
function image(w, h) {
  let seed = w * 1000 + h;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const data = new Float32Array(w * h * 4);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 1 : 0.3 * rand() ** 2 + (0.5 * i) / data.length + (rand() > 0.98 ? 6 : 0) - 0.01;
  return { data, w, h };
}

const SIZES = [[1, 1], [1, 9], [9, 1], [2, 3], [5, 4], [31, 17], [64, 48]];
const STAGES = {
  'cnr, default': (b, f) => b.cnr(f, 4, [18.4, 73.6]),
  'cnr, strongest': (b, f) => b.cnr(f, 20, [4, 4000]),
  'cnr, blur only': (b, f) => b.cnr(f, 0.5, [0, 0]),
  'cnr, despike only': (b, f) => b.cnr(f, 0, [4, 16]),
  'cnr, off': (b, f) => b.cnr(f, 0, [0, 0]),
  'gaussian blur': (b, f) => b._separable(f, gaussKernel(3)),
  'wide falloff blur': (b, f) => b._separable(f, expKernel(20)),
  'disc 1': (b, f) => b.disc(f, 1),
  'disc 4': (b, f) => b.disc(f, 4),
  'disc rounding to 0': (b, f) => b.disc(f, 0.5),
  'chromatic aberration': (b, f) => b.ca(f, 0.01),
  'chromatic aberration, one sample': (b, f) => b.ca(f, 0.01, 1),
  halation: (b, f) => b.halation(f, 0.6, 8, 0.75, 120),
};

function compare(a, b) {
  expect([b.w, b.h, b.data.length]).toEqual([a.w, a.h, a.data.length]);
  let worst = 0;
  for (let i = 0; i < a.data.length; i++) {
    const x = a.data[i], y = b.data[i];
    if (Number.isNaN(x) !== Number.isNaN(y)) throw new Error(`value ${i}: ${x} in JavaScript, ${y} in WebAssembly`);
    if (!Number.isNaN(x)) worst = Math.max(worst, Math.abs(x - y));
  }
  return worst;
}

describe('WebAssembly kernels match the JavaScript', () => {
  for (const [name, stage] of Object.entries(STAGES)) {
    it(name, () => {
      for (const [w, h] of SIZES) {
        const f = image(w, h), before = f.data.slice();
        expect(compare(stage(js, f), stage(wasm, f)), `${w} x ${h}`).toBeLessThan(1e-4);
        expect(f.data).toEqual(before);
      }
      expect(wasm.kernels).toBe(kernels); // no silent fallback
    });
  }

  it('NaN spreads to the same pixels', () => {
    const f = image(31, 17);
    f.data[(8 * 31 + 15) * 4] = NaN;
    for (const name of ['cnr, default', 'cnr, despike only', 'gaussian blur', 'disc 4', 'chromatic aberration']) {
      expect(compare(STAGES[name](js, f), STAGES[name](wasm, f)), name).toBeLessThan(1e-4);
    }
  });

  it('goes on in JavaScript when WebAssembly fails', () => {
    const b = new CpuBackend(), f = image(9, 7);
    b.kernels = { disc() { throw new WebAssembly.RuntimeError('unreachable'); } };
    expect(compare(js.disc(f, 2), b.disc(f, 2))).toBe(0);
    expect(b.kernels).toBe(null);
  });
});
