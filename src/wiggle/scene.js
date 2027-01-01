// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Written 2026-12-30 for Flashnack. Builds the views of a four-lens camera from
// one photo and its depth: clean the depth, tear the picture at depth edges,
// paint the band behind each edge once (the plate), and shift both per view.
// Everything moves sideways only, so all of it works row by row.

/** Highest strength: how far the nearest and farthest points slide apart, as a share of the width. */
export const MAX_SHIFT = 0.04;
const TEAR = 0.045;     // depth step (0..1) between neighbours that counts as an edge
const HALO = 1 / 320;    // of the long side: the photo's own soft edge, and the depth map's error there, that travel with the front object
const FEATHER = 2.5;    // px over which the front object's edge fades into the plate
const SOFT = 5;         // px beside an edge that may hold some of the front object's blur: no paint from there

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Scale a disparity map (near = high) to 0..1 between its 1st and 99th percentile. */
export function normalise(d) {
  const s = Float32Array.from(d).sort();
  const lo = s[Math.floor(s.length * 0.01)], hi = s[Math.floor(s.length * 0.99)], k = 1 / Math.max(hi - lo, 1e-6);
  return Float32Array.from(d, (v) => clamp((v - lo) * k, 0, 1));
}

/** Display-like brightness, used to line depth edges up with the photo's edges. */
function lightness(rgba, n) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.min(1, Math.max(0, rgba[i * 4] * 0.27 + rgba[i * 4 + 1] * 0.67 + rgba[i * 4 + 2] * 0.06)) ** (1 / 2.2);
  return out;
}

/** Running max of a line of n values, `step` apart. */
function maxLine(src, dst, at, step, n, r) {
  for (let i = 0; i < n; i++) {
    let m = -Infinity;
    for (let j = Math.max(0, i - r), e = Math.min(n - 1, i + r); j <= e; j++) { const v = src[at + j * step]; if (v > m) m = v; }
    dst[at + i * step] = m;
  }
}
function dilate(d, w, h, r) {
  const a = new Float32Array(w * h), b = new Float32Array(w * h);
  for (let y = 0; y < h; y++) maxLine(d, a, y * w, 1, w, r);
  for (let x = 0; x < w; x++) maxLine(a, b, x, w, h, r);
  return b;
}

/**
 * Bring a small depth map to photo size. Between two depths, a pixel takes the
 * side whose colour it looks like, so edges come out sharp and follow the photo.
 */
export function refineDepth(small, sw, sh, rgba, w, h) {
  const light = lightness(rgba, w * h), out = new Float32Array(w * h);
  const rx = sw / w, ry = sh / h, step = Math.max(1, Math.round(1 / rx)), near = [];
  for (let y = 0; y < h; y++) {
    const fy = clamp((y + 0.5) * ry - 0.5, 0, sh - 1), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = clamp((x + 0.5) * rx - 0.5, 0, sw - 1), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const a = small[y0 * sw + x0], b = small[y0 * sw + x1], c = small[y1 * sw + x0], e = small[y1 * sw + x1];
      const mix = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
      // Look one more cell out: a model's edge is a ramp a few cells wide.
      let lo = mix, hi = mix;
      near.length = 0;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
        const v = small[clamp(y0 + j, 0, sh - 1) * sw + clamp(x0 + i, 0, sw - 1)];
        near.push(v);
        if (v < lo) lo = v; if (v > hi) hi = v;
      }
      if (hi - lo < TEAR) { out[y * w + x] = mix; continue; }
      const me = light[y * w + x], mid = (lo + hi) / 2;
      let wl = 1e-6, wh = 1e-6, sl = 0, shi = 0, q = 0;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++, q++) {
        const d = near[q];
        const g = light[clamp(y + j * step, 0, h - 1) * w + clamp(x + i * step, 0, w - 1)] - me;
        const k = Math.exp(-(g * g) / 0.004 - (i * i + j * j) / 4);
        if (d < mid) { wl += k; sl += k * d; } else { wh += k; shi += k * d; }
      }
      // Lean on the model's own value when the colours do not tell.
      const t = clamp((mix - lo) / (hi - lo), 0, 1);
      const pick = wh / (wl + wh) * 0.6 + t * 0.4;
      out[y * w + x] = pick > 0.5 ? shi / wh || hi : sl / wl || lo;
    }
  }
  return out;
}

/**
 * Split photo and depth into the photo layer and a plate for what lies behind
 * its edges. maxShift: the largest slide in px that will be asked for.
 * label: 0 = background colours to paint with, 1 = band to paint, 2 = front object, 3 = beside the edge. Paint is only ever taken from 0 and 2, and only at the depth it belongs to.
 * mirror: for a band pixel, the background pixel as far on the other side of the edge (its grain is borrowed).
 * anchor: the nearest background pixel that is clear of the edge.
 */
export function splitLayers(depth, w, h, maxShift) {
  const n = w * h;
  const rim = Math.max(2, Math.round(Math.max(w, h) * HALO)), d = dilate(depth, w, h, rim);
  flattenStairs(d, w, h, rim);
  const alpha = new Float32Array(n).fill(1), plateDepth = Float32Array.from(d), label = new Uint8Array(n), mirror = new Int32Array(n), anchor = new Int32Array(n);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w - 1; x++) {
      const a = d[row + x], b = d[row + x + 1];
      if (Math.abs(a - b) <= TEAR) continue;
      const dir = b > a ? 1 : -1, back = Math.min(a, b), start = b > a ? x + 1 : x;
      const band = Math.ceil(maxShift * Math.abs(a - b)) + 3;
      for (let i = 0; i < band * 3 + 8; i++) {
        const q = start + i * dir;
        if (q < 0 || q >= w || d[row + q] <= back + TEAR) break;
        const p = row + q;
        if (i < FEATHER) alpha[p] = Math.min(alpha[p], (i + 0.5) / FEATHER);
        if (i < band) {
          if (label[p] !== 1 || back < plateDepth[p]) { plateDepth[p] = back; mirror[p] = row + clamp(start - (i + 1 + SOFT) * dir, 0, w - 1); anchor[p] = row + clamp(start - (1 + SOFT) * dir, 0, w - 1); }
          label[p] = 1;
        } else if (label[p] !== 1) label[p] = 2;
      }
      for (let i = 1; i <= SOFT; i++) {
        const q = start - i * dir;
        if (q < 0 || q >= w || Math.abs(d[row + q] - back) > TEAR) break;
        if (!label[row + q]) label[row + q] = 3;
      }
    }
  }
  return { w, h, depth: d, alpha, plateDepth: steady(plateDepth, label, w, h), label, mirror, anchor };
}

/**
 * A blurred outline gives a depth that climbs in narrow steps. Each step would tear off on its own and show up as
 * a stripe, so steps of at most `most` px join the object they lead up to.
 */
function flattenStairs(d, w, h, most) {
  for (let y = 0; y < h; y++) for (const dir of [1, -1]) { // walk down from the near side, both ways
    const end = y * w + (dir > 0 ? w - 1 : 0);
    let p = y * w + (dir > 0 ? 0 : w - 1);
    while (p !== end) {
      const top = d[p]; p += dir;
      if (top - d[p] <= TEAR) continue;
      let q = p;
      while (q !== end && Math.abs(d[q + dir] - d[q]) <= TEAR) q += dir;
      if (q === end || d[q] - d[q + dir] <= TEAR || (q - p) * dir >= most) continue;
      for (let i = p; i !== q + dir; i += dir) d[i] = top;
      p = q;
    }
  }
}

/**
 * The depth behind an edge is found row by row, and rows that disagree show up as streaks. Every band pixel
 * therefore takes the depth that a quarter of the band around it lies behind.
 */
function steady(plateDepth, label, w, h) {
  const ry = Math.max(2, Math.round(Math.max(w, h) / 120)), rx = ry >> 1, out = Float32Array.from(plateDepth), LEVELS = 2048, count = new Int32Array(LEVELS), level = new Int16Array(w * h).fill(-1);
  for (let i = 0; i < level.length; i++) if (label[i] === 1) level[i] = Math.round(Math.min(1, Math.max(0, plateDepth[i])) * (LEVELS - 1));
  for (let x = 0; x < w; x++) { // a window slides down every column; `at` is its answer, `below` how many lie farther away than that
    let n = 0, at = 0, below = 0;
    const row = (y, add) => { for (let i = Math.max(0, x - rx); i <= Math.min(w - 1, x + rx); i++) { const v = level[y * w + i]; if (v >= 0) { count[v] += add; n += add; if (v < at) below += add; } } };
    for (let y = 0; y < Math.min(h, ry); y++) row(y, 1);
    for (let y = 0; y < h; y++) {
      if (y + ry < h) row(y + ry, 1);
      if (y > ry) row(y - ry - 1, -1);
      if (level[y * w + x] < 0) continue;
      const rank = (n - 1) >> 2;
      while (below > rank) below -= count[--at];
      while (below + count[at] <= rank) below += count[at++];
      out[y * w + x] = at / (LEVELS - 1);
    }
    for (let y = Math.max(0, h - 1 - ry); y < h; y++) row(y, -1);
  }
  return out;
}

/**
 * Paint the band behind each edge. Every band pixel gets the mean colour of the
 * background beside its edge, over an area that widens with the distance, plus
 * the grain and texture found as far on the other side of the edge. Only pixels
 * at the plate's own depth count, so the front object never bleeds in.
 * Returns a new RGBA plate.
 */
export function paintPlate(rgba, { w, h, depth, plateDepth, label, mirror, anchor }) {
  const out = Float32Array.from(rgba), mean = [0, 0, 0], near = [0, 0, 0];
  const average = (at, r, back, res) => {
    const x = at % w, y = (at - x) / w, step = r > 6 ? 2 : 1;
    let n = 0;
    res[0] = res[1] = res[2] = 0;
    // even rows and columns when skipping, for every pixel alike: otherwise neighbours see different samples and the paint gets stripes
    for (let j = Math.max(0, y - r) & -step; j <= Math.min(h - 1, y + r); j += step) for (let i = Math.max(0, x - r) & -step; i <= Math.min(w - 1, x + r); i += step) {
      const q = j * w + i;
      if (label[q] === 1 || label[q] === 3 || Math.abs(depth[q] - back) > TEAR) continue;
      res[0] += rgba[q * 4]; res[1] += rgba[q * 4 + 1]; res[2] += rgba[q * 4 + 2]; n++;
    }
    if (n) { res[0] /= n; res[1] /= n; res[2] /= n; }
    return n;
  };
  for (let p = 0; p < label.length; p++) {
    if (label[p] !== 1) continue;
    const back = plateDepth[p], a = anchor[p], m = mirror[p], far = Math.abs(p - a);
    let n = 0;
    for (let r = 2 + (far >> 1); !n && r < 64; r *= 2) n = average(a, r, back, mean);
    if (!n) for (let k = 0; k < 3; k++) mean[k] = rgba[a * 4 + k];
    const grain = Math.abs(depth[m] - back) <= TEAR && label[m] !== 1 && average(m, 2, back, near) > 4;
    for (let k = 0; k < 3; k++) out[p * 4 + k] = mean[k] * (grain ? clamp(rgba[m * 4 + k] / Math.max(near[k], 1e-5), 0.5, 1.6) : 1);
  }
  return out;
}

const encode = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const decode = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/**
 * The parts of the picture the fill network has to see: one box around the band in every
 * TILE x TILE square, with MARGIN px around it. The network needs the photo's full size:
 * on a half-size picture nearly all of its gain is lost.
 */
const TILE = 512, MARGIN = 48;
export function fillBoxes({ w, h, label }) {
  const boxes = [];
  for (let ty = 0; ty < h; ty += TILE) for (let tx = 0; tx < w; tx += TILE) {
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = ty; y < Math.min(h, ty + TILE); y++) for (let x = tx; x < Math.min(w, tx + TILE); x++) if (label[y * w + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    // core: what this box may change. The large network halves the size four times, so the sides are multiples of 16.
    if (x1 >= 0) boxes.push({ core: [x0, y0, x1, y1], left: x0 - MARGIN, top: y0 - MARGIN, w: Math.ceil((x1 - x0 + 1 + 2 * MARGIN) / 16) * 16, h: Math.ceil((y1 - y0 + 1 + 2 * MARGIN) / 16) * 16 });
  }
  return boxes;
}

/**
 * What the network sees of a box, 14 planes: photo, painted plate and the photo mirrored over the edge (sRGB), which
 * pixels are band, which are the front object's rim, both depths and the outline. gain evens out the exposure.
 */
export function fillInput(rgba, plate, { w, h, label, depth, plateDepth, mirror, alpha }, gain, box) {
  const n = box.w * box.h, x = new Float32Array(14 * n), see = (v) => encode(clamp(v * gain, 0, 1));
  for (let j = 0; j < box.h; j++) for (let i = 0; i < box.w; i++) {
    const p = clamp(box.top + j, 0, h - 1) * w + clamp(box.left + i, 0, w - 1), o = j * box.w + i, m = label[p] === 1 ? mirror[p] : p;
    for (let c = 0; c < 3; c++) { x[c * n + o] = see(rgba[p * 4 + c]); x[(3 + c) * n + o] = see(plate[p * 4 + c]); x[(6 + c) * n + o] = see(rgba[m * 4 + c]); }
    x[9 * n + o] = +(label[p] === 1); x[10 * n + o] = +(label[p] >= 2);
    x[11 * n + o] = clamp(depth[p], 0, 1); x[12 * n + o] = clamp(plateDepth[p], 0, 1); x[13 * n + o] = alpha[p];
  }
  return x;
}

/** Put the network's answer for a box (output y for input x) into `plate` (the band's colours) and `alpha` (the outline), in place. */
export function addFill(plate, alpha, { w, label }, gain, box, x, y) {
  const n = box.w * box.h, [x0, y0, x1, y1] = box.core;
  for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
    const p = j * w + i, o = (j - box.top) * box.w + i - box.left;
    if (label[p] === 1) for (let c = 0; c < 3; c++) plate[p * 4 + c] = Math.max(0, plate[p * 4 + c] + (decode(clamp(y[c * n + o], 0, 1)) - decode(x[(3 + c) * n + o])) / gain);
    if (label[p]) alpha[p] = y[3 * n + o];
  }
}

/** Sample a row at a fractional x (Catmull-Rom, kept within its neighbours so lights do not ring). */
function sample(img, row, x, w, out) {
  const i = Math.floor(x), t = x - i;
  const p1 = (row + i) * 4;
  if (t < 1e-4) { out[0] = img[p1]; out[1] = img[p1 + 1]; out[2] = img[p1 + 2]; return; }
  const p0 = (row + Math.max(0, i - 1)) * 4, p2 = (row + Math.min(w - 1, i + 1)) * 4, p3 = (row + Math.min(w - 1, i + 2)) * 4;
  for (let k = 0; k < 3; k++) {
    const a = img[p0 + k], b = img[p1 + k], c = img[p2 + k], d = img[p3 + k];
    const v = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    out[k] = clamp(v, Math.min(b, c), Math.max(b, c));
  }
}

/** Which source column lands on each output column of one row, nearest layer first. */
function project(depth, row, w, slide, focus, src, z, skip) {
  src.fill(-1); z.fill(-1);
  let x0 = -slide * (depth[row] - focus);
  for (let x = 0; x < w - 1; x++) {
    const a = depth[row + x], b = depth[row + x + 1], x1 = x + 1 - slide * (b - focus);
    if (x1 > x0 && Math.abs(a - b) <= TEAR && !(skip && (skip[row + x] === 2 || skip[row + x + 1] === 2))) {
      for (let t = Math.max(0, Math.ceil(x0)), e = Math.min(w - 1, Math.floor(x1)); t <= e; t++) {
        const u = (t - x0) / (x1 - x0), q = a + (b - a) * u;
        if (q > z[t]) { z[t] = q; src[t] = x + u; }
      }
    }
    x0 = x1;
  }
}

/**
 * One view. slide: px between depth 0 and 1, negative for the other side.
 * Returns { data, left, right }: columns outside left..right were not photographed.
 */
export function renderView(layers, rgba, plate, slide, focus) {
  const { w, h, depth, alpha, plateDepth, label } = layers;
  const out = new Float32Array(w * h * 4);
  const src = new Float32Array(w), z = new Float32Array(w), srcP = new Float32Array(w), zP = new Float32Array(w);
  const c = [0, 0, 0], p = [0, 0, 0];
  let left = 0, right = w - 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    project(depth, row, w, slide, focus, src, z, null);
    project(plateDepth, row, w, slide, focus, srcP, zP, label);
    let first = -1, last = -1;
    for (let t = 0; t < w; t++) {
      const o = (row + t) * 4;
      let a = 0;
      if (src[t] >= 0) {
        const i = Math.floor(src[t]), u = src[t] - i;
        a = alpha[row + i] * (1 - u) + alpha[row + Math.min(w - 1, i + 1)] * u;
        sample(rgba, row, src[t], w, c);
      }
      if (srcP[t] >= 0 && a < 1) {
        sample(plate, row, srcP[t], w, p);
        for (let k = 0; k < 3; k++) out[o + k] = c[k] * a + p[k] * (1 - a);
      } else if (src[t] >= 0) for (let k = 0; k < 3; k++) out[o + k] = c[k];
      else continue;
      out[o + 3] = 1;
      if (first < 0) first = t;
      last = t;
    }
    if (first < 0) continue;
    left = Math.max(left, first); right = Math.min(right, last);
    // Rare gaps: carry on the farther side's colour.
    for (let t = first; t <= last; t++) {
      if (out[(row + t) * 4 + 3]) continue;
      let e = t;
      while (!out[(row + e) * 4 + 3]) e++;
      const from = Math.max(z[t - 1], zP[t - 1]) <= Math.max(z[e], zP[e]) ? t - 1 : e;
      for (; t < e; t++) out.copyWithin((row + t) * 4, (row + from) * 4, (row + from) * 4 + 4);
    }
    // Outside the photo: repeat the border (it is cropped away afterwards).
    for (let t = 0; t < first; t++) out.copyWithin((row + t) * 4, (row + first) * 4, (row + first) * 4 + 4);
    for (let t = last + 1; t < w; t++) out.copyWithin((row + t) * 4, (row + last) * 4, (row + last) * 4 + 4);
  }
  return { data: out, left, right };
}

/** Depth that stays still by default: the front part of what is in the middle of the photo. */
export function defaultFocus(depth, w, h) {
  const v = [];
  for (let y = Math.floor(h * 0.25); y < h * 0.75; y += 4) for (let x = Math.floor(w * 0.3); x < w * 0.7; x += 4) v.push(depth[y * w + x]);
  v.sort((a, b) => a - b);
  return v[Math.floor(v.length * 0.7)] ?? 0.5;
}

/** Median depth around a point (0..1 across the photo). */
export function depthAt(depth, w, h, { x, y }) {
  const cx = Math.round(x * (w - 1)), cy = Math.round(y * (h - 1)), v = [];
  for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) v.push(depth[clamp(cy + j, 0, h - 1) * w + clamp(cx + i, 0, w - 1)]);
  return v.sort((a, b) => a - b)[40];
}

/** Cut columns left..right out of a picture, with rows top..top+height. */
export function crop(data, w, { left, top, width, height }) {
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) out.set(data.subarray(((top + y) * w + left) * 4, ((top + y) * w + left + width) * 4), y * width * 4);
  return out;
}

/** The largest crop with the photo's own shape inside the given limits; even sizes, because video needs them. */
export function cropBox(w, h, { left, right, top = 0, bottom = h - 1 }) {
  const k = Math.min((right - left + 1) / w, (bottom - top + 1) / h);
  const width = Math.floor(w * k / 2) * 2, height = Math.floor(h * k / 2) * 2;
  return { left: Math.round((left + right + 1 - width) / 2), top: Math.round((top + bottom + 1 - height) / 2), width, height };
}

/** Turn an RGBA picture by q quarter turns clockwise, like the renderer does. */
export function quarterTurns(data, w, h, q) {
  if (!q) return { data, w, h };
  const [W, H] = q % 2 ? [h, w] : [w, h], out = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [sx, sy] = q === 1 ? [y, h - 1 - x] : q === 2 ? [w - 1 - x, h - 1 - y] : [w - 1 - y, x];
    const a = (sy * w + sx) * 4;
    out.set(data.subarray(a, a + 4), (y * W + x) * 4);
  }
  return { data: out, w: W, h: H };
}
