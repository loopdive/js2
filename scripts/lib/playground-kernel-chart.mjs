// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#10176) What the two playground kernel charts share: optimizer on (`generate-playground-benchmark-sidebar.mjs`) and
 * optimizer off (`generate-playground-benchmark-sidebar-no-jit.mjs`). They differ in the V8 flags that pin the tier.
 * Those are startup flags, so every measurement runs in its own `node` (`scripts/no-jit-bench-child.mjs`).
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { PREPARED_COMPILER_PATH } from "../compiler-bundle.mjs";
import { PLAYGROUND_WASM_OPTIMIZE_LEVEL, preparePlaygroundArtifacts } from "./playground-benchmark-wasm.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const CHILD_SCRIPT = resolve(ROOT, "scripts/no-jit-bench-child.mjs");
const WASM_EXPERIMENTAL_FLAGS = ["--experimental-wasm-stringref", "--experimental-wasm-custom-descriptors"];

export const KERNELS = [
  { path: "examples/benchmarks/fib.ts", exportName: "bench_fib" },
  { path: "examples/benchmarks/loop.ts", exportName: "bench_loop" },
  { path: "examples/benchmarks/string.ts", exportName: "bench_string" },
  { path: "examples/benchmarks/array.ts", exportName: "bench_array" },
];

/**
 * Every kernel does at least 1,000 steps. A run below this bound did none of them: the optimizer had worked out the
 * result, and the time is that of an empty call.
 */
const SHORTEST_RUN_US = 0.05;

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stddev(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

/** The child's last line is its result. What it says on stderr reaches the log. */
function runChild(v8Flags, args) {
  const stdout = execFileSync(process.execPath, [...WASM_EXPERIMENTAL_FLAGS, ...v8Flags, CHILD_SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return JSON.parse(stdout.trim().split(/\r?\n/).pop());
}

/** One row: the kernel's JavaScript, its WasmGC build and its linear memory build, each pinned to the chart's tier. */
async function measureKernel(entry, artifactDir, { mode, jsFlags, wasmFlags, forceOptimizedJs }) {
  const exported = `--export=${entry.exportName}`;
  const { wasmPath, linearPath, jsSourcePath } = await preparePlaygroundArtifacts(ROOT, entry, artifactDir, {
    forceOptimizedJs,
  });
  const wasmSamples = (path) => runChild(wasmFlags, ["--lane=wasm", `--wasm=${path}`, exported]).samplesUs;
  const wasm = wasmSamples(wasmPath);
  const linear = wasmSamples(linearPath);
  // With `--expect-tier` the child fails when V8 dropped the function from its optimizing tier: slow JavaScript would
  // flatter the ratio.
  const js = runChild(jsFlags, [
    "--lane=js",
    `--js-source=${jsSourcePath}`,
    exported,
    ...(forceOptimizedJs ? ["--expect-tier=optimized"] : []),
  ]);
  return {
    path: entry.path,
    compilerPath: PREPARED_COMPILER_PATH,
    measuredAt: new Date().toISOString(),
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    wasmOptimized: true,
    wasmOptimizeLevel: PLAYGROUND_WASM_OPTIMIZE_LEVEL,
    mode,
    jsFlags,
    wasmFlags,
    ...(js.optStatusAfter === undefined ? {} : { jsOptStatus: js.optStatusAfter }),
    wasmUs: median(wasm),
    ...(median(linear) < SHORTEST_RUN_US
      ? { linearProblem: "LLVM works out the result while compiling, so no loop is left to time." }
      : { linearUs: median(linear), linearStdUs: stddev(linear) }),
    jsUs: median(js.samplesUs),
    wasmStdUs: stddev(wasm),
    jsStdUs: stddev(js.samplesUs),
    measuredRounds: wasm.length,
  };
}

/**
 * Measure every kernel and write the rows to `output`, or publish them as `file` for the benchmark page and the
 * playground.
 */
export async function publishKernelChart({ file, output, ...tier }) {
  const artifactDir = resolve(ROOT, ".tmp", `kernel-chart-${process.pid}`);
  mkdirSync(artifactDir, { recursive: true });
  const rows = [];
  try {
    for (const entry of KERNELS) {
      const row = await measureKernel(entry, artifactDir, tier);
      const time = (key) => `${row[key]?.toFixed(1)}us`;
      console.log(`${tier.mode} ${entry.path}: wasm=${time("wasmUs")} linear=${time("linearUs")} js=${time("jsUs")}`);
      rows.push(row);
    }
  } finally {
    rmSync(artifactDir, { recursive: true, force: true });
  }
  const results = output ? resolve(output) : resolve(ROOT, "benchmarks/results", file);
  mkdirSync(dirname(results), { recursive: true });
  writeFileSync(results, `${JSON.stringify(rows, null, 2)}\n`);
  if (output) return;
  for (const site of ["website/public", "website/playground/public"]) {
    const published = resolve(ROOT, site, "benchmarks/results", file);
    mkdirSync(dirname(published), { recursive: true });
    copyFileSync(results, published);
  }
}
