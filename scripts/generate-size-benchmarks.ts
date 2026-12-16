#!/usr/bin/env npx tsx
/**
 * Generate module size + cold start benchmarks for the landing page.
 *
 * (#8054) Every Wasm module is compiled on the Prepared whole-program path (`src/benchmarks/prepared-compile.ts`,
 * through `scripts/lib/playground-benchmark-wasm.mjs`): the playground benchmark kernels and the how-it-works fib
 * snippet, host-free on `standalone`. DOM entries wait for #8053 and are published as paused rows.
 *
 * For each kernel:
 *   - JS module size (raw + gzip): the kernel as the JS lane loads it
 *   - Wasm binary size (raw + gzip)
 *   - JS parse time (new Function(transpiled))
 *   - Wasm compile time (new WebAssembly.Module(binary))
 *
 * A Prepared module needs no host JS, so the host-JS figures are 0 and the totals equal the Wasm figures.
 *
 * Outputs:
 *   benchmarks/results/size-benchmarks.json
 *   benchmarks/results/loadtime-benchmarks.json + benchmarks/results/loadtime/**
 *   (copies under website/public/benchmarks/results for the Vite dev server)
 *
 * Usage:
 *   pnpm run generate:size-benchmarks
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import * as ts from "typescript";
import { PREPARED_COMPILER_PATH } from "./compiler-bundle.mjs";
import {
  compilePlaygroundKernel,
  PLAYGROUND_WASM_OPTIMIZE_LEVEL,
  playgroundKernelSource,
} from "./lib/playground-benchmark-wasm.mjs";
import { calibrateBenchmarkBatchSize, timeBenchmarkBatch } from "../benchmarks/timing.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const RESULTS_PATH = path.resolve(ROOT, "benchmarks", "results", "size-benchmarks.json");
const PUBLIC_PATH = path.resolve(ROOT, "website", "public", "benchmarks", "results", "size-benchmarks.json");
const LOADTIME_RESULTS_PATH = path.resolve(ROOT, "benchmarks", "results", "loadtime-benchmarks.json");
const LOADTIME_PUBLIC_PATH = path.resolve(
  ROOT,
  "website",
  "public",
  "benchmarks",
  "results",
  "loadtime-benchmarks.json",
);
const LOADTIME_RESULTS_DIR = path.resolve(ROOT, "benchmarks", "results", "loadtime");
const LOADTIME_PUBLIC_DIR = path.resolve(ROOT, "website", "public", "benchmarks", "results", "loadtime");
const BINARYEN_BUNDLE_PATH = path.resolve(ROOT, "node_modules", "binaryen", "index.js");
const HOST_FREE_RUNTIME_PATH = path.resolve(ROOT, "scripts", "lib", "host-free-wasm.mjs");

/** The in-page wasm-opt the landing page's live rerun uses (loads the copied `binaryen.js`). */
const LOADTIME_OPTIMIZER_SOURCE = `let binaryenModulePromise = null;

function addBinaryenFeature(features, featureFlags, name) {
  const flag = featureFlags?.[name];
  return typeof flag === "number" ? features | flag : features;
}

async function loadBinaryen() {
  if (binaryenModulePromise) return binaryenModulePromise;
  binaryenModulePromise = (async () => {
    const browserLike = typeof window !== "undefined" || typeof globalThis.WorkerGlobalScope !== "undefined";
    const globalObject = globalThis;
    const hadProcess = "process" in globalObject;
    const hadOwnProcess = Object.prototype.hasOwnProperty.call(globalObject, "process");
    const previousProcess = globalObject.process;

    if (browserLike && hadProcess) {
      try {
        globalObject.process = undefined;
      } catch {
        // Some runtimes expose a non-writable process global.
      }
    }

    try {
      const mod = await import(new URL("./binaryen.js", import.meta.url).href);
      return mod.default ?? mod;
    } catch {
      return null;
    } finally {
      if (browserLike) {
        if (hadProcess && hadOwnProcess) {
          globalObject.process = previousProcess;
        } else if (!hadOwnProcess) {
          try {
            delete globalObject.process;
          } catch {
            globalObject.process = undefined;
          }
        }
      }
    }
  })();
  return binaryenModulePromise;
}

export async function optimizeWasm(binary, options = {}) {
  const binaryen = await loadBinaryen();
  if (!binaryen?.readBinary) {
    return {
      binary,
      optimized: false,
      warning: "wasm-opt is unavailable in this browser benchmark runtime.",
    };
  }

  const featureFlags = binaryen.Features ?? binaryen.features;
  if (!featureFlags) {
    return {
      binary,
      optimized: false,
      warning: "wasm-opt feature flags are unavailable in this browser benchmark runtime.",
    };
  }

  let mod;
  try {
    mod = binaryen.readBinary(binary);
  } catch (error) {
    return {
      binary,
      optimized: false,
      warning: "wasm-opt could not read benchmark module: " + (error?.message || String(error)),
    };
  }

  const previousOptimizeLevel =
    typeof binaryen.getOptimizeLevel === "function" ? binaryen.getOptimizeLevel() : undefined;
  const previousShrinkLevel = typeof binaryen.getShrinkLevel === "function" ? binaryen.getShrinkLevel() : undefined;

  try {
    let features = 0;
    for (const name of ["GC", "ReferenceTypes", "ExceptionHandling", "BulkMemory", "MutableGlobals"]) {
      features = addBinaryenFeature(features, featureFlags, name);
    }
    if (typeof mod.setFeatures === "function") mod.setFeatures(features);

    const requestedLevel = Number.isFinite(options.level) ? Math.trunc(options.level) : 4;
    const level = Math.max(1, Math.min(4, requestedLevel));
    if (typeof binaryen.setOptimizeLevel === "function") {
      binaryen.setOptimizeLevel(level >= 4 ? 3 : level);
    }
    if (typeof binaryen.setShrinkLevel === "function") {
      binaryen.setShrinkLevel(level >= 4 ? 1 : 0);
    }

    const optimizePasses = level >= 4 ? 3 : 1;
    for (let pass = 0; pass < optimizePasses; pass++) {
      mod.optimize();
    }

    return {
      binary: new Uint8Array(mod.emitBinary()),
      optimized: true,
    };
  } catch (error) {
    return {
      binary,
      optimized: false,
      warning: "wasm-opt failed for benchmark module: " + (error?.message || String(error)),
    };
  } finally {
    if (typeof binaryen.setOptimizeLevel === "function" && previousOptimizeLevel !== undefined) {
      binaryen.setOptimizeLevel(previousOptimizeLevel);
    }
    if (typeof binaryen.setShrinkLevel === "function" && previousShrinkLevel !== undefined) {
      binaryen.setShrinkLevel(previousShrinkLevel);
    }
    mod?.dispose?.();
  }
}
`;

// ---------------------------------------------------------------------------
// Inline snippets for the how-it-works section (match what's shown in HTML)
// ---------------------------------------------------------------------------

const HOW_FIB_JS = `function fibonacci(n) {
  if (n <= 1) return n;
  return fibonacci(n - 1) + fibonacci(n - 2);
}

export function run() {
  return fibonacci(10);
}`;

const HOW_FIB_TS = `function fibonacci(n: number): number {
  if (n <= 1) return n;
  return fibonacci(n - 1) + fibonacci(n - 2);
}
export function run(): number {
  return fibonacci(10);
}`;

/** The DOM capability the paused entries wait for. */
const DOM_PAUSED_UNTIL = "#8053";

// ---------------------------------------------------------------------------
// Benchmark files (playground/examples/benchmarks/)
// ---------------------------------------------------------------------------

interface BenchmarkFile {
  name: string;
  label: string;
  path: string;
  pausedUntil?: string;
}

const BENCHMARKS: BenchmarkFile[] = [
  { name: "fib", label: "fibonacci", path: "examples/benchmarks/fib.ts" },
  { name: "loop", label: "loop 1M", path: "examples/benchmarks/loop.ts" },
  { name: "string", label: "string concat", path: "examples/benchmarks/string.ts" },
  { name: "array", label: "array fill+sum", path: "examples/benchmarks/array.ts" },
  { name: "dom", label: "DOM 100 els", path: "examples/benchmarks/dom.ts", pausedUntil: DOM_PAUSED_UNTIL },
  { name: "style", label: "style churn", path: "examples/benchmarks/style.ts", pausedUntil: DOM_PAUSED_UNTIL },
  { name: "calendar", label: "default calendar", path: "examples/dom/calendar.ts", pausedUntil: DOM_PAUSED_UNTIL },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function gzip(data: Buffer | Uint8Array): number {
  return zlib.gzipSync(data).byteLength;
}

/** The kernel as the JS lane loads it: an ES module without type annotations. */
function toBrowserModuleSource(source: string): string {
  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  }).outputText;
}

/** The same module as a script body, for `new Function` parse timing. */
function toScriptSource(jsModule: string): string {
  return jsModule.replace(/^export\s+/gm, "");
}

/** Measure per-call time in ms using scheduler-sized batches. */
function timeSync(fn: () => void, iterations = 20): { medianMs: number; batchSize: number } {
  const batchSize = calibrateBenchmarkBatchSize(fn);
  timeBenchmarkBatch(fn, batchSize);
  const timings: number[] = [];
  for (let i = 0; i < iterations; i++) {
    timings.push(timeBenchmarkBatch(fn, batchSize) / batchSize);
  }
  timings.sort((a, b) => a - b);
  const mid = timings.length >> 1;
  const medianMs = timings.length % 2 ? timings[mid]! : (timings[mid - 1]! + timings[mid]!) / 2;
  return { medianMs, batchSize };
}

const round4 = (ms: number) => Math.round(ms * 1e4) / 1e4;

interface PausedEntry {
  name: string;
  label: string;
  compilerPath: typeof PREPARED_COMPILER_PATH;
  pausedUntil: string;
}

interface SizeEntry {
  name: string;
  label: string;
  compilerPath: typeof PREPARED_COMPILER_PATH;
  wasmOptimized: true;
  wasmOptimizeLevel: number;
  jsSizeRaw: number;
  jsSizeGzip: number;
  wasmSizeRaw: number;
  wasmSizeGzip: number;
  hostJsGzip: 0;
  wasmTotalGzip: number;
  jsParseMs: number;
  jsParseBatchSize: number;
  wasmCompileMs: number;
  wasmCompileBatchSize: number;
  hostJsParseMs: 0;
  hostJsParseBatchSize: number;
  wasmTotalMs: number;
}

type LoadtimeEntry =
  | {
      name: string;
      label: string;
      path: string;
      exportName: string;
      jsUrl: string;
      wasmUrl: string;
      compilerPath: typeof PREPARED_COMPILER_PATH;
      wasmOptimized: true;
      wasmOptimizeLevel: number;
    }
  | (PausedEntry & { path: string });

const loadtimeEntries: LoadtimeEntry[] = [];

function pausedEntry(name: string, label: string, pausedUntil: string): PausedEntry {
  console.log(` paused until ${pausedUntil}`);
  return { name, label, compilerPath: PREPARED_COMPILER_PATH, pausedUntil };
}

/** Sizes and parse/compile times of one kernel: its JS module against its Prepared Wasm module. */
function measureSizes(name: string, label: string, jsModule: string, wasmBinary: Uint8Array): SizeEntry {
  const jsBuf = Buffer.from(jsModule, "utf8");
  const scriptSource = toScriptSource(jsModule);
  const jsParse = timeSync(() => {
    new Function(scriptSource);
  });
  const binaryBuffer = Buffer.from(wasmBinary);
  const wasmCompile = timeSync(() => {
    new WebAssembly.Module(binaryBuffer);
  });
  const wasmSizeGzip = gzip(wasmBinary);
  const wasmCompileMs = round4(wasmCompile.medianMs);
  const entry: SizeEntry = {
    name,
    label,
    compilerPath: PREPARED_COMPILER_PATH,
    wasmOptimized: true,
    wasmOptimizeLevel: PLAYGROUND_WASM_OPTIMIZE_LEVEL,
    jsSizeRaw: jsBuf.byteLength,
    jsSizeGzip: gzip(jsBuf),
    wasmSizeRaw: wasmBinary.byteLength,
    wasmSizeGzip,
    hostJsGzip: 0,
    wasmTotalGzip: wasmSizeGzip,
    jsParseMs: round4(jsParse.medianMs),
    jsParseBatchSize: jsParse.batchSize,
    wasmCompileMs,
    wasmCompileBatchSize: wasmCompile.batchSize,
    hostJsParseMs: 0,
    hostJsParseBatchSize: 1,
    wasmTotalMs: wasmCompileMs,
  };
  console.log(
    ` JS: ${entry.jsSizeGzip}B gzip / ${entry.jsParseMs.toFixed(4)}ms | Wasm: ${entry.wasmSizeGzip}B gzip / ${entry.wasmCompileMs.toFixed(4)}ms`,
  );
  return entry;
}

/** One playground benchmark: its kernel (the example minus `main` and the UI helpers), measured and published. */
async function measureBenchmark(bench: BenchmarkFile): Promise<SizeEntry | PausedEntry> {
  if (bench.pausedUntil) {
    const paused = pausedEntry(bench.name, bench.label, bench.pausedUntil);
    loadtimeEntries.push({ ...paused, path: bench.path });
    return paused;
  }
  const exportName = `bench_${bench.name}`;
  const kernel = playgroundKernelSource(ROOT, bench.path);
  const build = await compilePlaygroundKernel(kernel, exportName);
  const jsModule = toBrowserModuleSource(kernel);
  emitLoadtimeArtifacts(bench, exportName, jsModule, build.binary);
  return measureSizes(bench.name, bench.label, jsModule, build.binary);
}

function emitLoadtimeArtifacts(bench: BenchmarkFile, exportName: string, jsModule: string, wasmBinary: Uint8Array) {
  for (const dir of [LOADTIME_RESULTS_DIR, LOADTIME_PUBLIC_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${bench.name}.mjs`), jsModule);
    fs.writeFileSync(path.join(dir, `${bench.name}.wasm`), wasmBinary);
  }
  loadtimeEntries.push({
    name: bench.name,
    label: bench.label,
    path: bench.path,
    exportName,
    jsUrl: `loadtime/${bench.name}.mjs`,
    wasmUrl: `loadtime/${bench.name}.wasm`,
    compilerPath: PREPARED_COMPILER_PATH,
    wasmOptimized: true,
    wasmOptimizeLevel: PLAYGROUND_WASM_OPTIMIZE_LEVEL,
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// A refusal throws with the Prepared path's message: the artifacts publish every measured entry or none, like the
// playground sidebars that compile the same kernels.
console.log("Generating size benchmarks...\n");
// The loadtime directory holds exactly this run's assets (the lifecycle validator checks the set).
for (const dir of [LOADTIME_RESULTS_DIR, LOADTIME_PUBLIC_DIR]) fs.rmSync(dir, { recursive: true, force: true });

console.log("How-it-works snippets:");
process.stdout.write("  fib ...");
const fibBuild = await compilePlaygroundKernel(HOW_FIB_TS, "run");
const fibEntry = measureSizes("fib", "fibonacci", HOW_FIB_JS, fibBuild.binary);
process.stdout.write("  dom ...");
const domEntry = pausedEntry("dom", "DOM append", DOM_PAUSED_UNTIL);

console.log("\nPlayground benchmarks:");
const benchmarkResults: (SizeEntry | PausedEntry)[] = [];
for (const bench of BENCHMARKS) {
  process.stdout.write(`  ${bench.name} ...`);
  benchmarkResults.push(await measureBenchmark(bench));
}

const output = {
  timestamp: new Date().toISOString(),
  howItWorks: {
    fib: fibEntry,
    dom: domEntry,
  },
  benchmarks: benchmarkResults,
};

fs.mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
fs.writeFileSync(RESULTS_PATH, JSON.stringify(output, null, 2) + "\n");

fs.mkdirSync(path.dirname(PUBLIC_PATH), { recursive: true });
fs.copyFileSync(RESULTS_PATH, PUBLIC_PATH);

const loadtimeOutput = {
  timestamp: new Date().toISOString(),
  benchmarks: loadtimeEntries,
};
const loadtimeRuntimeSource = `${fs.readFileSync(HOST_FREE_RUNTIME_PATH, "utf8")}\n${LOADTIME_OPTIMIZER_SOURCE}`;
for (const dir of [LOADTIME_RESULTS_DIR, LOADTIME_PUBLIC_DIR]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(LOADTIME_RESULTS_PATH, JSON.stringify(loadtimeOutput, null, 2) + "\n");
fs.writeFileSync(LOADTIME_PUBLIC_PATH, JSON.stringify(loadtimeOutput, null, 2) + "\n");
fs.writeFileSync(path.join(LOADTIME_RESULTS_DIR, "runtime.js"), loadtimeRuntimeSource);
fs.writeFileSync(path.join(LOADTIME_PUBLIC_DIR, "runtime.js"), loadtimeRuntimeSource);
// The results copy is committed (benchmark-refresh.yml); the public copy is a
// gitignored build output that only the Vite dev server needs (#6796).
fs.copyFileSync(BINARYEN_BUNDLE_PATH, path.join(LOADTIME_RESULTS_DIR, "binaryen.js"));
fs.copyFileSync(BINARYEN_BUNDLE_PATH, path.join(LOADTIME_PUBLIC_DIR, "binaryen.js"));

console.log(`\nWrote ${RESULTS_PATH}`);
console.log(`Copied to ${PUBLIC_PATH}`);
console.log(`Wrote ${LOADTIME_RESULTS_PATH}`);
console.log(`Copied to ${LOADTIME_PUBLIC_PATH}`);
console.log(`Copied Binaryen wasm-opt bundle to loadtime benchmark assets`);
