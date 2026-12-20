// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Written 2026-11-23 for Flashnack; rebuilt 2026-12-20 on a Forma model.
// The Flashback ONE35 V2: the shapes come from public/models/one35-v2.glb
// (made by models/one35-v2.mjs with Forma), the materials are set here by the
// part names. Units are millimetres; x runs along the width (grip at -x), y is
// up, z points out of the front. The Flashback wordmark is left off on purpose.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { COLOURWAYS } from './colourways.js';

export { COLOURWAYS };

const H = 53, GRIP_D = 31.5, TOP = H / 2;

// Loaded once, when the 3D chunk is first imported: the model and the studio light
// (a Poly Haven HDRI, CC0) it is lit and reflected by.
const [gltf, studio] = await Promise.all([
  new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/one35-v2.glb`),
  new HDRLoader().loadAsync(`${import.meta.env.BASE_URL}env/studio_small_09.hdr`),
]);
studio.mapping = THREE.EquirectangularReflectionMapping;
export { studio };
const source = gltf.scene;
source.traverse((o) => {
  if (!o.isMesh) return;
  // Forma shares one mesh between parts of the same shape and places each with its node's
  // transform: bake that in (and metres -> mm), so every part owns geometry in model space.
  o.updateMatrix();
  const g = o.geometry = o.geometry.clone().applyMatrix4(o.matrix).scale(1000, 1000, 1000);
  o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1);
  // Parts that move turn and slide about their own centre.
  if (['shutter', 'knob', 'winder'].includes(o.name)) {
    g.computeBoundingBox();
    const c = g.boundingBox.getCenter(new THREE.Vector3());
    g.translate(-c.x, -c.y, -c.z);
    o.position.copy(c);
  }
  if (/^(body|band|leather)_/.test(o.name)) boxUVs(g, o.name.startsWith('leather') ? 0.045 : 0.09);
});

/** Box-projected UVs (scale: repeats per mm), so the grain textures need no unwrap. */
function boxUVs(g, scale) {
  const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    const [u, v] = ax >= ay && ax >= az ? [z, y] : ay >= az ? [x, z] : [x, y];
    uv[2 * i] = u * scale; uv[2 * i + 1] = v * scale;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (g.index) g.computeTangents();
}

// ---- textures drawn on canvases (once) ------------------------------------------------------
function dataTexture(size, fill) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), img = g.createImageData(size, size);
  fill(img.data, size);
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
const seeded = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

/** Height field -> tangent-space normal map pixels. */
function normalsFrom(hf, size, strength, d) {
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = (xx, yy) => hf[((yy + size) % size) * size + ((xx + size) % size)];
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1), i = (y * size + x) * 4;
    d[i] = (-dx / l * 0.5 + 0.5) * 255; d[i + 1] = (dy / l * 0.5 + 0.5) * 255; d[i + 2] = (1 / l * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
}

/** Moulded leatherette: rounded Voronoi cells with deep seams, tileable. */
let leatherNormal = null;
function leatherTexture() {
  if (leatherNormal) return leatherNormal;
  leatherNormal = dataTexture(1024, (d, size) => {
    const rnd = seeded(11), G = 22, cell = size / G, pts = [];
    for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) pts.push([(gx + 0.15 + rnd() * 0.7) * cell, (gy + 0.15 + rnd() * 0.7) * cell, 0.75 + rnd() * 0.5]);
    const hf = new Float32Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
      let f1 = 1e9, f2 = 1e9, w1 = 1;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        const cx = (gx + ox + G) % G, cy = (gy + oy + G) % G, p = pts[cy * G + cx];
        const px = p[0] + (gx + ox - cx) * cell, py = p[1] + (gy + oy - cy) * cell;
        const dd = Math.hypot(x - px, y - py) / p[2];
        if (dd < f1) { f2 = f1; f1 = dd; w1 = p[2]; } else if (dd < f2) f2 = dd;
      }
      const edge = (f2 - f1) / cell; // 0 on a seam
      hf[y * size + x] = Math.sqrt(Math.min(1, edge * 4.5)) * (0.9 + 0.1 * w1) - 0.25 * (f1 / cell) ** 2;
    }
    normalsFrom(hf, size, 3.2, d);
  });
  return leatherNormal;
}

/** Fine spark-eroded grain of moulded plastic. */
let grainNormal = null;
function grainTexture() {
  if (grainNormal) return grainNormal;
  grainNormal = dataTexture(512, (d, size) => {
    const rnd = seeded(5), hf = new Float32Array(size * size);
    for (let k = 0; k < 9000; k++) {
      const cx = rnd() * size, cy = rnd() * size, r = 1 + rnd() * 2.2, h = rnd();
      for (let y = Math.floor(-r); y <= r; y++) for (let x = Math.floor(-r); x <= r; x++) {
        const q = 1 - Math.hypot(x, y) / r;
        if (q <= 0) continue;
        const i = ((Math.round(cy + y) + size) % size) * size + ((Math.round(cx + x) + size) % size);
        hf[i] = Math.max(hf[i], q * h);
      }
    }
    normalsFrom(hf, size, 1.4, d);
  });
  return grainNormal;
}

/** The LCD frame counter; returns a texture and a function to show a number. */
function lcd() {
  const c = document.createElement('canvas');
  c.width = 192; c.height = 112;
  const g = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const show = (text, dim = false) => {
    g.fillStyle = '#9aa592'; g.fillRect(0, 0, 192, 112);
    const grd = g.createLinearGradient(0, 0, 0, 112);
    grd.addColorStop(0, 'rgba(255,255,255,0.10)'); grd.addColorStop(1, 'rgba(0,0,0,0.12)');
    g.fillStyle = grd; g.fillRect(0, 0, 192, 112);
    g.font = '700 84px ui-monospace, Menlo, monospace';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = 'rgba(30,38,28,0.10)'; g.fillText('88', 96, 60);
    g.fillStyle = dim ? 'rgba(24,30,22,0.35)' : '#182016'; g.fillText(text, 96, 60);
    tex.needsUpdate = true;
  };
  return { tex, show };
}

// ---- the camera --------------------------------------------------------------------------
/**
 * Build the camera. Returns { group, parts, setColourway(id), showCount(n), setFlashSwitch(on), setLed(v), setFlashGlow(v), dispose(), size }.
 * parts.* carry userData.action ('shutter' | 'flash' | 'winder') for picking.
 */
export function buildCamera(colourwayId = COLOURWAYS[0].id) {
  const group = source.clone(true);
  const disposables = [];
  const track = (x) => { disposables.push(x); return x; };
  const phys = (o) => track(new THREE.MeshPhysicalMaterial(o));
  const grain = grainTexture(), leather = leatherTexture();
  const v2 = (s) => new THREE.Vector2(s, s);

  const mat = {
    body: phys({ roughness: 0.5, normalMap: grain, normalScale: v2(0.05), specularIntensity: 0.6 }),
    leather: phys({ roughness: 0.62, normalMap: leather, normalScale: v2(0.9), specularIntensity: 0.55 }),
    band: phys({ roughness: 0.46, normalMap: grain, normalScale: v2(0.05), specularIntensity: 0.6 }),
    grey: phys({ color: '#8f8981', roughness: 0.5, normalMap: grain, normalScale: v2(0.05) }),
    winder: phys({ color: '#c4c4c0', roughness: 0.32, metalness: 0.55 }),
    black: phys({ color: '#0e0e0f', roughness: 0.7 }),
    bezel: phys({ color: '#161618', roughness: 0.3, clearcoat: 0.5, clearcoatRoughness: 0.2 }),
    lensGlass: phys({ color: '#ffffff', roughness: 0.02, transmission: 1, thickness: 1.2, ior: 1.62, iridescence: 1, iridescenceIOR: 1.9, iridescenceThicknessMinimum: 260, iridescenceThicknessMaximum: 420 }),
    glass: phys({ color: '#ffffff', roughness: 0.02, transmission: 1, thickness: 1, ior: 1.5 }),
    flash: phys({ color: '#ffffff', roughness: 0.06, transmission: 1, thickness: 1, ior: 1.5, emissive: '#fff4dc', emissiveIntensity: 0 }),
    chrome: phys({ color: '#e8e8e8', roughness: 0.12, metalness: 1 }),
    led: phys({ color: '#2a0606', roughness: 0.3, clearcoat: 1, emissive: '#ff2a1a', emissiveIntensity: 0 }),
  };
  const insideColours = {
    inside_battery: '#2d5fd0', inside_board: '#1e4d31', inside_chip: '#262626', inside_cap: '#1a1a1a', inside_spool: '#2a2a2a',
    inside_lens_module: '#151515', inside_wire_red: '#d63a2a', inside_wire_yellow: '#f0b72a', inside_wire_green: '#2e9b4f',
  };
  const inside = [], parts = {};
  group.traverse((o) => {
    if (!o.isMesh) return;
    const n = o.name;
    o.castShadow = o.receiveShadow = true;
    if (n in insideColours) {
      o.material = phys({ color: insideColours[n], roughness: n.includes('wire') ? 0.4 : 0.5, metalness: n === 'inside_chip' ? 0.3 : 0 });
      inside.push(o);
      return;
    }
    o.material =
      n.startsWith('body_') ? mat.body :
      n.startsWith('band_') ? mat.band :
      n.startsWith('leather_') ? mat.leather :
      n === 'black_lens_bezel' ? mat.bezel :
      n.startsWith('black_') ? mat.black :
      n === 'glass_lens' ? mat.lensGlass :
      n.startsWith('glass_') ? mat.glass :
      n.startsWith('chrome_') ? mat.chrome :
      n === 'flash_lens' ? mat.flash :
      n === 'winder' ? mat.winder :
      n === 'led' ? mat.led : mat.grey;
    parts[n] = o;
  });
  parts.shutter.userData.action = 'shutter';
  parts.knob.userData.action = 'flash';
  parts.winder.userData.action = 'winder';
  const knobX = parts.knob.position.x;

  // The frame counter sits under the glass of the LCD window on top.
  const counter = lcd();
  track(counter.tex);
  const lcdPlane = new THREE.Mesh(track(new THREE.PlaneGeometry(9.6, 5.6)), track(new THREE.MeshBasicMaterial({ map: counter.tex })));
  lcdPlane.position.set(5, TOP - 1.68, -3);
  lcdPlane.rotation.set(-Math.PI / 2, 0, Math.PI); // reads the right way up from behind, where the photographer is
  group.add(lcdPlane);

  function setColourway(id) {
    const cw = COLOURWAYS.find((c) => c.id === id) || COLOURWAYS[0];
    const crystal = !!cw.crystal;
    for (const m of [mat.body, mat.leather]) {
      m.color.set(crystal ? '#f2f5f7' : cw.body);
      m.transmission = crystal ? 1 : 0;
      m.thickness = crystal ? 1.6 : 0;
      m.ior = 1.49;
      m.needsUpdate = true;
    }
    mat.body.roughness = crystal ? 0.1 : 0.5;
    mat.leather.roughness = crystal ? 0.3 : 0.62;
    mat.band.color.set(cw.band);
    for (const o of inside) o.visible = crystal;
    return cw;
  }
  setColourway(colourwayId);

  return {
    group,
    parts: { shutter: parts.shutter, knob: parts.knob, winder: parts.winder, flashLens: parts.flash_lens, led: parts.led, lcdPlane },
    setColourway,
    showCount: (n, dim) => counter.show(String(n).padStart(2, '0'), dim),
    setFlashSwitch(on) { parts.knob.position.x = knobX + (on ? 4 : -4); },
    setLed(v) { mat.led.emissiveIntensity = v; },
    setFlashGlow(v) { mat.flash.emissiveIntensity = v; },
    dispose() { for (const d of disposables) d.dispose?.(); },
    size: { W: 106, H, D: GRIP_D },
  };
}
