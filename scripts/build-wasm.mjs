// Flashnack - SPDX-License-Identifier: GPL-3.0-only
// Builds wasm/ into src/cpu/kernels.wasm. Needs rustup (https://rustup.rs),
// which fetches the toolchain in wasm/rust-toolchain.toml by itself.
import { execFileSync } from 'node:child_process';
import { copyFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const crate = fileURLToPath(new URL('../wasm', import.meta.url));
const target = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(crate, 'target');
execFileSync('cargo', ['build', '--release', '--locked'], { cwd: crate, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: target } });
const out = fileURLToPath(new URL('../src/cpu/kernels.wasm', import.meta.url));
copyFileSync(join(target, 'wasm32-unknown-unknown/release/flashnack_kernels.wasm'), out);
console.log(`src/cpu/kernels.wasm: ${statSync(out).size} bytes`);
