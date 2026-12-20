import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The Forma model (models/one35-v2.mjs) and src/camera3d/model.js meet only through
// part names: check the built GLB has every part the app looks up, in a sensible size.
const glb = readFileSync(new URL('../../public/models/one35-v2.glb', import.meta.url));
const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
const names = json.nodes.map((n) => n.name);

describe('ONE35 V2 model', () => {
  it('is a glTF 2 binary', () => {
    expect(glb.toString('ascii', 0, 4)).toBe('glTF');
    expect(glb.readUInt32LE(4)).toBe(2);
  });
  it('has the parts the viewer moves and lights', () => {
    for (const n of ['shutter', 'knob', 'winder', 'flash_lens', 'led', 'glass_lens', 'black_lens_bezel', 'glass_lcd']) expect(names).toContain(n);
  });
  it('has every material group', () => {
    for (const p of ['body_', 'band_', 'leather_', 'black_', 'glass_', 'chrome_', 'inside_']) expect(names.some((n) => n.startsWith(p))).toBe(true);
  });
  it('is about 106 x 53 x 32 mm', () => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const node of json.nodes) {
      if (node.name.startsWith('inside_')) continue;
      const a = json.accessors[json.meshes[node.mesh].primitives[0].attributes.POSITION];
      const s = node.scale || [1, 1, 1], t = node.translation || [0, 0, 0];
      // Shared meshes are placed by scale and translation (rotation only on inside parts).
      for (let i = 0; i < 3; i++) {
        const v = [a.min[i] * s[i] + t[i], a.max[i] * s[i] + t[i]];
        lo[i] = Math.min(lo[i], ...v); hi[i] = Math.max(hi[i], ...v);
      }
    }
    const size = hi.map((h, i) => (h - lo[i]) * 1000);
    expect(size[0]).toBeGreaterThan(105.5);
    expect(size[0]).toBeLessThan(107.5); // the leatherette adds half a millimetre at the grip end
    expect(size[1]).toBeGreaterThan(53);
    expect(size[1]).toBeLessThan(58); // the band wraps under it, the shutter stands on top
    expect(size[2]).toBeGreaterThan(30);
    expect(size[2]).toBeLessThan(37); // grip, lens and winder
  });
});
