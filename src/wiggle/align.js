// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Written 2026-12-30 for Flashnack. For photos taken by sliding the camera:
// follow the movement, pick evenly spaced frames, and line them up so that the
// subject stays put while the background moves.

/** Brightness (0..1) of an RGBA picture, averaged down to `w` pixels wide. scale: 255 for bytes, 1 for linear floats. */
export function grey(rgba, sw, sh, w, scale = 255) {
  const h = Math.max(1, Math.round(sh * w / sw)), data = new Float32Array(w * h), kx = sw / w, ky = sh / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let j = Math.floor(y * ky), je = Math.max(j + 1, Math.floor((y + 1) * ky)); j < je && j < sh; j++) {
      for (let i = Math.floor(x * kx), ie = Math.max(i + 1, Math.floor((x + 1) * kx)); i < ie && i < sw; i++) {
        const p = (j * sw + i) * 4;
        s += rgba[p] * 0.3 + rgba[p + 1] * 0.59 + rgba[p + 2] * 0.11; n++;
      }
    }
    const v = s / n / scale;
    data[y * w + x] = scale === 1 ? Math.min(1, Math.max(0, v)) ** (1 / 2.2) : v;
  }
  return { data, w, h };
}

/**
 * Where a (2r+1)² patch of `a` around (cx, cy) went in `b`: { dx, dy, err, texture }.
 * The patch's own brightness is taken out, so exposure changes do not matter.
 */
export function matchPatch(a, b, cx, cy, r, reachX, reachY, dx0 = 0, dy0 = 0) {
  const { w, h } = a, step = r > 10 ? 2 : 1, pts = [];
  let mean = 0;
  for (let j = -r; j <= r; j += step) for (let i = -r; i <= r; i += step) {
    const x = cx + i, y = cy + j;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    pts.push(x, y, a.data[y * w + x]); mean += a.data[y * w + x];
  }
  const n = pts.length / 3;
  mean /= n;
  let texture = 0;
  for (let k = 0; k < pts.length; k += 3) texture += (pts[k + 2] - mean) ** 2;
  const cost = (dx, dy) => {
    let s = 0, ss = 0, c = 0;
    for (let k = 0; k < pts.length; k += 3) {
      const x = pts[k] + dx, y = pts[k + 1] + dy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const e = b.data[y * w + x] - pts[k + 2];
      s += e; ss += e * e; c++;
    }
    return c < n * 0.6 ? Infinity : ss / c - (s / c) ** 2;
  };
  let best = Infinity, bx = dx0, by = dy0;
  for (let dy = dy0 - reachY; dy <= dy0 + reachY; dy++) for (let dx = dx0 - reachX; dx <= dx0 + reachX; dx++) {
    const e = cost(dx, dy);
    if (e < best) { best = e; bx = dx; by = dy; }
  }
  const part = (l, m, q) => (Number.isFinite(l + q) && l + q - 2 * m > 1e-12 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - q) / (l + q - 2 * m))) : 0);
  return { dx: bx + part(cost(bx - 1, by), best, cost(bx + 1, by)), dy: by + part(cost(bx, by - 1), best, cost(bx, by + 1)), err: best, texture: texture / n };
}

const median = (v) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

/** Movement of a grid of patches from a to b; flat patches are left out. */
function field(a, b, dx0 = 0, dy0 = 0) {
  const out = [], r = Math.round(a.w / 20);
  for (let gy = 1; gy < 7; gy++) for (let gx = 1; gx < 9; gx++) {
    const x = Math.round(gx * a.w / 9), y = Math.round(gy * a.h / 7);
    const m = matchPatch(a, b, x, y, r, Math.round(a.w / 26), Math.round(a.w / 40), dx0, dy0);
    if (m.texture > 2e-4 && m.err < m.texture * 0.5) out.push({ x, y, ...m });
  }
  return out;
}

/**
 * Pick `count` frames that are evenly spaced along the slide.
 * greys: small brightness pictures in the order they were taken.
 * Returns { picks } or { problem }, a sentence for the user.
 */
export function pickFrames(greys, count) {
  if (greys.length < count) return { problem: 'Too few frames. Try again and keep sliding until the ring is full.' };
  const at = [0], w = greys[0].w;
  let dx = 0, dy = 0, up = 0;
  for (let i = 1; i < greys.length; i++) {
    const f = field(greys[i - 1], greys[i], Math.round(dx), Math.round(dy));
    if (f.length > 3) { dx = median(f.map((m) => m.dx)); dy = median(f.map((m) => m.dy)); } else { dx = 0; dy = 0; }
    at.push(at[i - 1] + dx); up += dy;
  }
  // The longest stretch between the leftmost and rightmost position.
  let lo = 0, hi = 0;
  at.forEach((v, i) => { if (v < at[lo]) lo = i; if (v > at[hi]) hi = i; });
  const [a, b] = lo < hi ? [lo, hi] : [hi, lo], span = Math.abs(at[hi] - at[lo]);
  if (Math.abs(up) > span && Math.abs(up) > w * 0.02) return { problem: 'That went up or down. Slide the camera sideways.' };
  if (span < w * 0.02 || b - a + 1 < count) return { problem: 'Too little movement. Slide about a hand’s width sideways.' };
  const picks = [];
  for (let k = 0; k < count; k++) {
    const want = at[a] + (at[b] - at[a]) * k / (count - 1);
    let best = -1;
    for (let i = picks.length ? picks[picks.length - 1] + 1 : a; i <= b - (count - 1 - k); i++) if (best < 0 || Math.abs(at[i] - want) < Math.abs(at[best] - want)) best = i;
    picks.push(best);
  }
  return { picks };
}

/**
 * Line picture b up with a at the focus point. greys of the same size; focus in 0..1.
 * Returns { dx, dy, angle }: b's pixel for a's pixel p is R(angle)(p - c) + c + (dx, dy),
 * with c the focus point, in units of the grey picture's width.
 */
export function alignTo(a, b, focus) {
  const f = field(a, b), cx = focus.x * a.w, cy = focus.y * a.h;
  const fx = f.length ? median(f.map((m) => m.dx)) : 0, fy = f.length ? median(f.map((m) => m.dy)) : 0;
  // A sideways slide never moves things up or down, so dy that changes with x is rotation.
  let angle = 0;
  if (f.length > 6) {
    const slopes = [];
    for (let i = 0; i < f.length; i++) for (let j = i + 1; j < f.length; j++) if (Math.abs(f[j].x - f[i].x) > a.w / 5) slopes.push((f[j].dy - f[i].dy) / (f[j].x - f[i].x));
    angle = Math.max(-0.06, Math.min(0.06, median(slopes)));
  }
  const m = matchPatch(a, b, Math.round(cx), Math.round(cy), Math.round(a.w / 9), Math.round(a.w / 7), Math.round(a.w / 16), Math.round(fx), Math.round(fy));
  return { dx: m.dx / a.w, dy: m.dy / a.w, angle };
}

/** Redraw linear RGBA picture b on a's grid with the result of alignTo. Pixels from outside b get alpha 0. */
export function applyAlign(img, w, h, { dx, dy, angle }, focus) {
  const out = new Float32Array(w * h * 4), c = Math.cos(angle), s = Math.sin(angle), cx = focus.x * w, cy = focus.y * h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = c * (x - cx) - s * (y - cy) + cx + dx * w, Y = s * (x - cx) + c * (y - cy) + cy + dy * w;
    if (X < 0 || Y < 0 || X > w - 1 || Y > h - 1) continue;
    const i = Math.min(w - 2, Math.floor(X)), j = Math.min(h - 2, Math.floor(Y)), u = X - i, v = Y - j, p = (j * w + i) * 4, q = p + w * 4, o = (y * w + x) * 4;
    for (let k = 0; k < 3; k++) out[o + k] = (img[p + k] * (1 - u) + img[p + 4 + k] * u) * (1 - v) + (img[q + k] * (1 - u) + img[q + 4 + k] * u) * v;
    out[o + 3] = 1;
  }
  return out;
}
