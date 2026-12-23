// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Runs the CPU renderer's slow loops in WebAssembly (built from wasm/ with
// `npm run wasm`). Written 2026-12-23 for Flashnack.

export async function loadKernels(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes);
  const { memory, alloc, dealloc, separable, disc, cnr, ca } = instance.exports;

  // Copy the frame and any extra numbers in, change the pixels in place, copy them out.
  function run(f, extra, fn) {
    const pixels = f.w * f.h, spare = Math.ceil((extra?.byteLength || 0) / 16);
    const at = alloc(pixels + spare), extraAt = at + pixels * 16;
    try {
      new Float32Array(memory.buffer, at, f.data.length).set(f.data);
      if (extra) new Uint8Array(memory.buffer, extraAt, extra.byteLength).set(new Uint8Array(extra.buffer, extra.byteOffset, extra.byteLength));
      fn(at, extraAt);
      return { data: new Float32Array(memory.buffer, at, f.data.length).slice(), w: f.w, h: f.h };
    } finally {
      dealloc(at, pixels + spare);
    }
  }

  return {
    separable: (f, k) => run(f, k, (p, q) => separable(p, f.w, f.h, q, k.length)),
    disc: (f, r) => run(f, null, (p) => disc(p, f.w, f.h, r)),
    cnr: (f, sigma, sigmaColor, radius, green, other) => run(f, null, (p) => cnr(p, f.w, f.h, sigma, sigmaColor, radius, green, other)),
    // scales: one per sample. bands: a colour per sample. total: what each channel adds up to.
    ca: (f, scales, bands, total) => {
      const n = scales.length, table = new Float32Array((n + 1) * 4 + n * 2);
      bands.forEach((c, i) => table.set(c, i * 4));
      table.set([...total, 1], n * 4);
      new Float64Array(table.buffer, (n + 1) * 16, n).set(scales);
      return run(f, table, (p, q) => ca(p, f.w, f.h, q, q + (n + 1) * 16, n));
    },
  };
}
