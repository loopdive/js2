#!/usr/bin/env node
/**
 * Landing-page "warm speed" chart generator.
 *
 * Produces `benchmarks/results/playground-benchmark-sidebar.json`, the JIT-
 * optimized counterpart to `generate-playground-benchmark-sidebar-no-jit.mjs`
 * ("cold speed"). Both charts now use the same methodology: pin each side to
 * an explicit V8 tier via startup flags, instead of running N warmup calls
 * in-process and hoping the engine's dynamic tier-up heuristic lands on the
 * optimizing tier before the timed samples run.
 *
 * Why explicit pinning instead of natural warmup: V8's Wasm tier-up (Liftoff
 * -> TurboFan) and JS tier-up (Ignition/Sparkplug -> TurboFan) are both
 * driven by a dynamic, execution-count/byte-budget heuristic. Whether that
 * heuristic has promoted a given hot function by the time the timed samples
 * start is nondeterministic run-to-run — confirmed directly: the SAME
 * compiled binary, run repeatedly with only natural warmup, produced
 * wall-clock medians ranging over ~5x across process invocations, with
 * individual samples spiking to 4-6x their own run's median. Forcing one
 * tier explicitly (this file: TurboFan/optimized; the no-jit sibling:
 * Liftoff/baseline) removes that source of variance entirely.
 *
 * Why this needs child processes: `--no-liftoff` is a V8 startup flag — it
 * cannot be flipped at runtime. So each measurement runs in a fresh `node`
 * subprocess via `scripts/no-jit-bench-child.mjs` (shared, unmodified, with
 * the no-jit sibling — the child is flag-agnostic; it just warms up,
 * calibrates, and measures whatever function it's given).
 *
 * JS side: pinning via `%OptimizeFunctionOnNextCall`, not `--always-turbofan`.
 * `--always-turbofan` is a tuning/testing flag whose exact name and behavior
 * has drifted across V8 releases (confirmed: it exists on the sandbox's
 * Node v22 build but CI's Node v26 rejects it outright with "bad option").
 * `%OptimizeFunctionOnNextCall` is a stable native-syntax intrinsic V8's own
 * test suites depend on — it deterministically forces one specific function
 * to tier up on its next invocation, gated behind `--allow-natives-syntax`
 * (a flag that has existed, unchanged, for the intrinsic's entire lifetime).
 * The generated JS factory calls the benchmark once, requests the tier-up,
 * then calls it again so the exported function is already optimized before
 * the child's own warmup/measurement loop ever touches it.
 */

import { parseArgs } from "node:util";
import { publishKernelChart } from "./lib/playground-kernel-chart.mjs";

// V8 startup flags for the JS lane:
//   --allow-natives-syntax      permits the `%`-prefixed native-syntax
//                               intrinsics the generated JS factory (see
//                               `jsFactorySource` in
//                               `lib/playground-benchmark-wasm.mjs`) uses to force its
//                               own tier-up via `%OptimizeFunctionOnNextCall`,
//                               instead of depending on a version-sensitive
//                               tuning flag like the now-removed
//                               `--always-turbofan`.
//   --no-concurrent-recompilation
//                               forces TurboFan compilation onto the main
//                               thread instead of a background thread —
//                               defense-in-depth for determinism (no
//                               background-thread timing variance in when a
//                               compile actually completes relative to the
//                               calling code). NOT what fixes the fatal
//                               crash; see `jsFactorySource`.
//
// NOTE — `--no-maglev` was added here (#3769) on the theory that CI's JS lane
// was settling on Maglev, and has been REMOVED: that diagnosis was wrong and
// the flag was inert. The evidence for "maglev" was the #3759 assertion
// reporting status 41, decoded with `%GetOptimizationStatus` bit positions
// hardcoded from Node 22. Those positions shift between V8 releases
// (`kOptimized` 1<<4 -> 1<<3, `kTurboFanned` 1<<6 -> 1<<5), so on Node 26
// status 41 is actually isFunction|OPTIMIZED|TURBOFANNED — correctly tiered
// all along. Verified by running the same probe on a real Node 26: with AND
// without `--no-maglev` the status is identical (41) and the timing is
// identical (~344us), i.e. the flag changed nothing. The child now calibrates
// the optimized signature in-process instead of hardcoding bits.
const JS_WARM_FLAGS = ["--allow-natives-syntax", "--no-concurrent-recompilation"];

// V8 startup flag that skips Liftoff (the single-pass Wasm baseline
// compiler) entirely and compiles straight to TurboFan. This is the Wasm-side
// analogue of `--always-turbofan`: no baseline-to-optimized transition to be
// nondeterministic about.
const WASM_WARM_FLAGS = ["--no-liftoff"];

// A custom --output never overwrites the published figures.
const { values: options } = parseArgs({ options: { output: { type: "string" } } });

await publishKernelChart({
  file: "playground-benchmark-sidebar.json",
  output: options.output,
  mode: "warm",
  jsFlags: JS_WARM_FLAGS,
  wasmFlags: WASM_WARM_FLAGS,
  forceOptimizedJs: true,
});
