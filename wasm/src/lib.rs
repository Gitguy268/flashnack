// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// The slow loops of the CPU renderer in WebAssembly SIMD. Ported 2026-12-23
// from src/cpu/backend.js, whose stages follow LoFi Logic's shaders and
// core/effects.py (https://github.com/lofilogic/flashback-raw-editor).
// Every function matches the JavaScript method of the same name; the tests in
// tests/unit/cpu-wasm.test.js compare the two.
//
// Images are RGBA f32, one pixel per SIMD vector, and are changed in place.
#![cfg(target_arch = "wasm32")]

use core::arch::wasm32::*;

type Px = v128;

/// Room for `len` pixels (or any other data, 16 bytes at a time).
#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut Px {
    Box::into_raw(vec![f32x4_splat(0.0); len].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr` and `len` must come from one `alloc` call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut Px, len: usize) {
    drop(unsafe { Box::from_raw(core::ptr::slice_from_raw_parts_mut(ptr, len)) });
}

fn madd(a: v128, b: v128, c: v128) -> v128 {
    f32x4_add(f32x4_mul(a, b), c)
}

fn lanes(v: v128) -> [f32; 4] {
    [
        f32x4_extract_lane::<0>(v),
        f32x4_extract_lane::<1>(v),
        f32x4_extract_lane::<2>(v),
        f32x4_extract_lane::<3>(v),
    ]
}

fn opaque(p: Px) -> Px {
    f32x4_replace_lane::<3>(p, 1.0)
}

/// Blur with a 1D kernel in both directions, clamped to the edge.
///
/// # Safety
/// `img` must hold `w * h` pixels and `kernel` `n` numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn separable(img: *mut Px, w: usize, h: usize, kernel: *const f32, n: usize) {
    let img = unsafe { core::slice::from_raw_parts_mut(img, w * h) };
    let kernel: Vec<v128> = unsafe { core::slice::from_raw_parts(kernel, n) }
        .iter()
        .map(|&k| f32x4_splat(k))
        .collect();
    let half = n / 2;
    let mut tmp = vec![f32x4_splat(0.0); w * h];
    let mut line = vec![f32x4_splat(0.0); w + 2 * half];
    for (src, dst) in img.chunks_exact(w).zip(tmp.chunks_exact_mut(w)) {
        line[..half].fill(src[0]);
        line[half..half + w].copy_from_slice(src);
        line[half + w..].fill(src[w - 1]);
        weigh(dst, &kernel, |j| &line[j..j + w]);
    }
    for (y, dst) in img.chunks_exact_mut(w).enumerate() {
        weigh(dst, &kernel, |j| {
            let from = (y + j).saturating_sub(half).min(h - 1) * w;
            &tmp[from..from + w]
        });
        for p in dst {
            *p = opaque(*p);
        }
    }
}

/// Fill `dst` with the sum of `rows(j) * kernel[j]`. Several pixels side by side, so the processor
/// does not wait for one addition before it starts the next. Each pixel adds up in kernel order.
#[inline(always)]
fn weigh<'a>(dst: &mut [Px], kernel: &[v128], rows: impl Fn(usize) -> &'a [Px]) {
    const N: usize = 12; // What fits in the registers of any processor, with room for the rest.
    let (blocks, rest) = dst.as_chunks_mut::<N>();
    let done = blocks.len() * N;
    for (i, block) in blocks.iter_mut().enumerate() {
        let mut sums = [f32x4_splat(0.0); N];
        for (j, &k) in kernel.iter().enumerate() {
            let near: &[Px; N] = rows(j)[i * N..][..N].try_into().unwrap();
            for (sum, &p) in sums.iter_mut().zip(near) {
                *sum = madd(p, k, *sum);
            }
        }
        *block = sums;
    }
    for (i, out) in rest.iter_mut().enumerate() {
        *out = kernel
            .iter()
            .enumerate()
            .fold(f32x4_splat(0.0), |sum, (j, &k)| {
                madd(rows(j)[done + i], k, sum)
            });
    }
}

/// Mean over a disc of radius `r`, clamped to the edge.
///
/// # Safety
/// `img` must hold `w * h` pixels.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn disc(img: *mut Px, w: usize, h: usize, r: usize) {
    let img = unsafe { core::slice::from_raw_parts_mut(img, w * h) };
    let pad = Padded::new(w, h, r, |i| img[i]);
    let offsets: Vec<isize> = circle(r as isize)
        .map(|(dx, dy)| pad.offset(dx, dy))
        .collect();
    let n = f32x4_splat(offsets.len() as f32);
    for y in 0..h {
        for x in 0..w {
            let at = pad.index(x, y);
            let sum = offsets.iter().fold(f32x4_splat(0.0), |s, &o| {
                f32x4_add(s, pad.data[at.wrapping_add_signed(o)])
            });
            img[y * w + x] = opaque(f32x4_div(sum, n));
        }
    }
}

/// Points at most `r` from the centre.
fn circle(r: isize) -> impl Iterator<Item = (isize, isize)> {
    (-r..=r)
        .flat_map(move |dy| (-r..=r).map(move |dx| (dx, dy)))
        .filter(move |(dx, dy)| dx * dx + dy * dy <= r * r)
}

/// A plane with its edge pixels repeated `pad` times on every side, so the loops need no clamping.
struct Padded<T> {
    data: Vec<T>,
    stride: usize,
    pad: usize,
}

impl<T: Copy> Padded<T> {
    fn new(w: usize, h: usize, pad: usize, at: impl Fn(usize) -> T) -> Self {
        let stride = w + 2 * pad;
        let mut data = Vec::with_capacity(stride * (h + 2 * pad));
        for y in 0..h + 2 * pad {
            let row = y.saturating_sub(pad).min(h - 1) * w;
            data.extend((0..stride).map(|x| at(row + x.saturating_sub(pad).min(w - 1))));
        }
        Self { data, stride, pad }
    }
    fn index(&self, x: usize, y: usize) -> usize {
        (y + self.pad) * self.stride + x + self.pad
    }
    fn offset(&self, dx: isize, dy: isize) -> isize {
        dy * self.stride as isize + dx
    }
}

impl Padded<f32> {
    fn load(&self, at: usize) -> v128 {
        let four: &[f32; 4] = self.data[at..at + 4].try_into().unwrap();
        f32x4(four[0], four[1], four[2], four[3])
    }
}

/// Chroma noise reduction: a despike against the 3x3 median, then a bilateral blur, both on Lab a and b.
///
/// # Safety
/// `img` must hold `w * h` pixels.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn cnr(
    img: *mut Px,
    w: usize,
    h: usize,
    sigma: f32,
    sigma_color: f32,
    radius: usize,
    thr_green: f32,
    thr_other: f32,
) {
    let img = unsafe { core::slice::from_raw_parts_mut(img, w * h) };
    for p in img.iter_mut() {
        *p = to_lab(*p);
    }
    // Work four pixels at a time; the last few of a row run over into padding.
    let pad = radius.max(1) + 3;
    let mut a = Padded::new(w, h, pad, |i| f32x4_extract_lane::<1>(img[i]));
    let mut b = Padded::new(w, h, pad, |i| f32x4_extract_lane::<2>(img[i]));
    if thr_green > 0.0 {
        a = despike(&a, w, h, thr_green, thr_other);
        b = despike(&b, w, h, thr_other, thr_other);
    }
    let near: Vec<(isize, v128)> = if sigma > 0.0 {
        circle(radius as isize)
            .map(|(dx, dy)| {
                let far = (dx * dx + dy * dy) as f32;
                (
                    a.offset(dx, dy),
                    f32x4_splat((-0.5 * far / (sigma * sigma)).exp()),
                )
            })
            .collect()
    } else {
        Vec::new()
    };
    let falloff = f32x4_splat(-0.5 / (sigma_color * sigma_color));
    for y in 0..h {
        for x in (0..w).step_by(4) {
            let at = a.index(x, y);
            let (na, nb) = if near.is_empty() {
                (a.load(at), b.load(at))
            } else {
                (
                    bilateral(&a, at, &near, falloff),
                    bilateral(&b, at, &near, falloff),
                )
            };
            let (na, nb) = (lanes(na), lanes(nb));
            for (i, p) in img[y * w + x..(y * w + x + 4).min((y + 1) * w)]
                .iter_mut()
                .enumerate()
            {
                *p = from_lab(f32x4_extract_lane::<0>(*p), na[i], nb[i]);
            }
        }
    }
}

#[inline(always)]
fn bilateral(plane: &Padded<f32>, at: usize, near: &[(isize, v128)], falloff: v128) -> v128 {
    let centre = plane.load(at);
    let mut sum = f32x4_splat(0.0);
    let mut weights = f32x4_splat(0.0);
    for &(offset, spatial) in near {
        let v = plane.load(at.wrapping_add_signed(offset));
        let d = f32x4_sub(v, centre);
        let weight = f32x4_mul(spatial, exp(f32x4_mul(f32x4_mul(d, d), falloff)));
        // Summing the differences keeps f32 as exact here as the f64 sums in JavaScript.
        sum = madd(d, weight, sum);
        weights = f32x4_add(weights, weight);
    }
    f32x4_add(centre, f32x4_div(sum, weights))
}

/// e^x for x <= 0, to about 2e-7 of the result.
#[inline(always)]
fn exp(x: v128) -> v128 {
    let x = f32x4_max(x, f32x4_splat(-87.0));
    let n = f32x4_nearest(f32x4_mul(x, f32x4_splat(core::f32::consts::LOG2_E)));
    let r = madd(n, f32x4_splat(-0.693_359_4), x);
    let r = madd(n, f32x4_splat(2.121_944_4e-4), r);
    let mut p = f32x4_splat(1.0 / 720.0);
    for c in [1.0 / 120.0, 1.0 / 24.0, 1.0 / 6.0, 0.5, 1.0, 1.0] {
        p = madd(p, r, f32x4_splat(c));
    }
    let two_to_n = i32x4_shl(i32x4_add(i32x4_trunc_sat_f32x4(n), i32x4_splat(127)), 23);
    f32x4_mul(p, two_to_n)
}

/// Keep each value within `below` and `above` of the median of its 3x3 neighbours.
fn despike(plane: &Padded<f32>, w: usize, h: usize, below: f32, above: f32) -> Padded<f32> {
    let mut out = vec![0.0f32; w * h];
    let infinity = f32x4_splat(f32::INFINITY);
    for y in 0..h {
        for x in (0..w).step_by(4) {
            let at = plane.index(x, y);
            let load = |dx: isize, dy: isize| {
                let v = plane.load(at.wrapping_add_signed(plane.offset(dx, dy)));
                // NaN sorts last, as in a JavaScript typed array.
                v128_bitselect(v, infinity, f32x4_eq(v, v))
            };
            let m = median9([
                load(-1, -1),
                load(0, -1),
                load(1, -1),
                load(-1, 0),
                load(0, 0),
                load(1, 0),
                load(-1, 1),
                load(0, 1),
                load(1, 1),
            ]);
            let v = plane.load(at);
            let lo = f32x4_sub(m, f32x4_splat(below));
            let hi = f32x4_add(m, f32x4_splat(above));
            let v = v128_bitselect(lo, v128_bitselect(hi, v, f32x4_gt(v, hi)), f32x4_lt(v, lo));
            let n = (w - x).min(4);
            out[y * w + x..y * w + x + n].copy_from_slice(&lanes(v)[..n]);
        }
    }
    Padded::new(w, h, plane.pad, |i| out[i])
}

/// The middle of nine values (Paeth's 19-step exchange network).
#[inline(always)]
fn median9(mut v: [v128; 9]) -> v128 {
    for (i, j) in [
        (1, 2),
        (4, 5),
        (7, 8),
        (0, 1),
        (3, 4),
        (6, 7),
        (1, 2),
        (4, 5),
        (7, 8),
        (0, 3),
        (5, 8),
        (4, 7),
        (3, 6),
        (1, 4),
        (2, 5),
        (4, 7),
        (4, 2),
        (6, 4),
        (4, 2),
    ] {
        (v[i], v[j]) = (f32x4_pmin(v[i], v[j]), f32x4_pmax(v[i], v[j]));
    }
    v[4]
}

/// Chromatic aberration: `samples` copies scaled around the centre, each with its own colour.
/// `table` holds, per sample, one colour (4 numbers), then the weights to divide by (4 numbers).
/// `scales` holds one f64 per sample.
///
/// # Safety
/// `img` must hold `w * h` pixels, `table` `samples + 1` vectors and `scales` `samples` numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ca(
    img: *mut Px,
    w: usize,
    h: usize,
    table: *const v128,
    scales: *const f64,
    samples: usize,
) {
    let img = unsafe { core::slice::from_raw_parts_mut(img, w * h) };
    let (bands, total) =
        unsafe { core::slice::from_raw_parts(table, samples + 1) }.split_at(samples);
    let scales = unsafe { core::slice::from_raw_parts(scales, samples) };
    let columns: Vec<Vec<Tap>> = scales.iter().map(|&s| taps(w, s)).collect();
    let rows: Vec<Vec<Tap>> = scales.iter().map(|&s| taps(h, s)).collect();
    let src = img.to_vec();
    let mut sum = vec![f32x4_splat(0.0); w];
    for (y, dst) in img.chunks_exact_mut(w).enumerate() {
        sum.fill(f32x4_splat(0.0));
        for ((&band, columns), rows) in bands.iter().zip(&columns).zip(&rows) {
            let row = &rows[y];
            let (top, bottom) = (&src[row.a * w..][..w], &src[row.b * w..][..w]);
            let fy = f32x4_splat(row.t);
            for (s, c) in sum.iter_mut().zip(columns) {
                let fx = f32x4_splat(c.t);
                let mix = |line: &[Px]| madd(f32x4_sub(line[c.b], line[c.a]), fx, line[c.a]);
                let (t, b) = (mix(top), mix(bottom));
                *s = madd(madd(f32x4_sub(b, t), fy, t), band, *s);
            }
        }
        for (d, &s) in dst.iter_mut().zip(&sum) {
            *d = opaque(f32x4_div(s, total[0]));
        }
    }
}

/// Between which two pixels a sample falls, and how far along.
struct Tap {
    a: usize,
    b: usize,
    t: f32,
}

fn taps(n: usize, scale: f64) -> Vec<Tap> {
    let centre = n as f64 / 2.0;
    (0..n)
        .map(|i| {
            let p = (centre + (i as f64 - centre) * scale).clamp(0.0, (n - 1) as f64);
            let a = p as usize;
            Tap {
                a,
                b: (a + 1).min(n - 1),
                t: (p - a as f64) as f32,
            }
        })
        .collect()
}

// ---- Lab (cnr.wgsl) ----

const WHITE: v128 = f32x4(0.95265, 1.0, 1.00883, 1.0);

/// Cube root for x >= 0.
fn cbrt(x: v128) -> v128 {
    let guess = f32x4_mul(f32x4_convert_i32x4(x), f32x4_splat(1.0 / 3.0));
    let mut y = i32x4_add(i32x4_trunc_sat_f32x4(guess), i32x4_splat(709_921_077));
    for _ in 0..3 {
        let y3 = f32x4_mul(f32x4_mul(y, y), y);
        let up = f32x4_add(f32x4_add(y3, x), x);
        let down = f32x4_add(f32x4_add(y3, y3), x);
        y = f32x4_mul(y, f32x4_div(up, down));
    }
    y
}

fn to_lab(p: Px) -> Px {
    let (r, g, b) = (
        i32x4_shuffle::<0, 0, 0, 0>(p, p),
        i32x4_shuffle::<1, 1, 1, 1>(p, p),
        i32x4_shuffle::<2, 2, 2, 2>(p, p),
    );
    let xyz = madd(
        r,
        f32x4(0.662_454_2, 0.272_228_72, -0.005_574_649_5, 0.0),
        madd(
            g,
            f32x4(0.134_004_2, 0.674_081_8, 0.004_060_733_5, 0.0),
            f32x4_mul(b, f32x4(0.156_187_67, 0.053_689_517, 1.010_339_2, 0.0)),
        ),
    );
    let t = f32x4_div(f32x4_max(f32x4_splat(0.0), xyz), WHITE);
    let line = madd(t, f32x4_splat(7.787_037), f32x4_splat(0.137_931_03));
    let f = v128_bitselect(cbrt(t), line, f32x4_gt(t, f32x4_splat(0.008_856_452)));
    let (x, y, z) = (
        f32x4_extract_lane::<0>(f),
        f32x4_extract_lane::<1>(f),
        f32x4_extract_lane::<2>(f),
    );
    f32x4(116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z), 1.0)
}

fn from_lab(l: f32, a: f32, b: f32) -> Px {
    let y = (l + 16.0) / 116.0;
    let f = f32x4(a / 500.0 + y, y, y - b / 200.0, 0.0);
    let cube = f32x4_mul(f32x4_mul(f, f), f);
    let line = f32x4_div(
        f32x4_sub(f, f32x4_splat(0.137_931_03)),
        f32x4_splat(7.787_037),
    );
    let xyz = f32x4_mul(
        v128_bitselect(cube, line, f32x4_gt(f, f32x4_splat(0.206_896_55))),
        WHITE,
    );
    let (x, y, z) = (
        i32x4_shuffle::<0, 0, 0, 0>(xyz, xyz),
        i32x4_shuffle::<1, 1, 1, 1>(xyz, xyz),
        i32x4_shuffle::<2, 2, 2, 2>(xyz, xyz),
    );
    opaque(madd(
        x,
        f32x4(1.641_023_4, -0.663_662_85, 0.011_721_894, 0.0),
        madd(
            y,
            f32x4(-0.324_803_3, 1.615_331_6, -0.008_284_442, 0.0),
            f32x4_mul(z, f32x4(-0.236_424_7, 0.016_756_348, 0.988_394_9, 0.0)),
        ),
    ))
}
