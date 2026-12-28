#!/usr/bin/env node
/**
 * No-JIT counterpart to `generate-playground-benchmark-sidebar.mjs`.
 *
 * Produces `benchmarks/results/playground-benchmark-sidebar-no-jit.json` for
 * the second landing-page chart that compares baseline-tier execution on both
 * sides (V8 Ignition for JS, V8 Liftoff for Wasm).
 *
 * Why this needs child processes:
 *   The flags `--jitless` and `--no-wasm-tier-up --liftoff` are V8 startup
 *   flags — they cannot be flipped at runtime. So each measurement runs in a
 *   fresh `node` subprocess via `scripts/no-jit-bench-child.mjs`.
 *
 * Output shape is identical to the JIT sidebar JSON so the
 * benchmark page (benchmark-programs.js) reads both alike.
 */

import { publishKernelChart } from "./lib/playground-kernel-chart.mjs";

// V8 startup flags that disable every optimizing tier above the interpreter for
// regular JS execution. Sparkplug, Maglev, and Turbofan are all off; only
// Ignition runs the bytecode.
const JS_NO_JIT_FLAGS = ["--jitless", "--no-opt", "--no-turbofan", "--no-sparkplug", "--no-maglev"];

// V8 startup flags that pin Wasm execution to Liftoff (the single-pass baseline
// compiler). Turbofan tier-up is disabled so all calls keep running Liftoff
// code. This is the closest like-for-like analogue of `wasmtime` with
// `--cranelift-opt-level=0` (cranelift is wasmtime's required JIT — the
// "no-JIT" framing means "no optimizing tier").
const WASM_NO_JIT_FLAGS = ["--no-wasm-tier-up", "--liftoff"];

await publishKernelChart({
  file: "playground-benchmark-sidebar-no-jit.json",
  mode: "no-jit",
  jsFlags: JS_NO_JIT_FLAGS,
  wasmFlags: WASM_NO_JIT_FLAGS,
  forceOptimizedJs: false,
});
