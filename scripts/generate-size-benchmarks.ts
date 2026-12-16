#!/usr/bin/env npx tsx
/**
 * Generate module size + cold start benchmarks for the landing page.
 *
 * (#8054) Every Wasm module is compiled on the Prepared whole-program path (`src/benchmarks/prepared-compile.ts`,
 * through `scripts/lib/playground-benchmark-wasm.mjs`), host-free on `standalone`, and checked to compute what its JS
 * kernel computes. DOM entries wait for #8053 and the how-it-works fib snippet for #8088: both are paused rows. A
 * kernel the Prepared path refuses is a failed row that carries the refusal; the other rows still publish, so one
 * refusal does not fail the Pages build that runs this generator (`scripts/run-pages-build.mjs`).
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
import { PREPARED_COMPILER_PATH, stripTypes } from "./compiler-bundle.mjs";
import {
  compileCheckedKernel,
  PLAYGROUND_WASM_OPTIMIZE_LEVEL,
  playgroundKernelSource,
  stripImportsAndExports,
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

/** The DOM capability the paused DOM entries wait for. */
const DOM_PAUSED_UNTIL = "#8053";
/**
 * The how-it-works fib snippet is untyped once its annotations are stripped, so the Prepared path keeps the dynamic
 * runtime (about 20 KB gzip) where the page's WAT shows `number` as f64 throughout. It waits for #8088.
 */
const HOW_FIB_PAUSED_UNTIL = "#8088";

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

interface RowIdentity {
  name: string;
  label: string;
  compilerPath: typeof PREPARED_COMPILER_PATH;
}

/** A row that waits for a capability: it names the issue and carries no figures. */
interface PausedEntry extends RowIdentity {
  pausedUntil: string;
}

/** A kernel the Prepared path refused, or whose Wasm disagreed with its JS: the row carries the message (#3904). */
interface FailedEntry extends RowIdentity {
  status: "failed";
  error: string;
}

interface SizeEntry extends RowIdentity {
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

type UnmeasuredEntry = PausedEntry | FailedEntry;

interface LoadtimeEntry extends RowIdentity {
  path: string;
  exportName: string;
  jsUrl: string;
  wasmUrl: string;
  wasmOptimized: true;
  wasmOptimizeLevel: number;
}

/** One playground benchmark's size row, loadtime row and, when measured, the two assets the loadtime row names. */
interface BenchmarkResult {
  size: SizeEntry | UnmeasuredEntry;
  loadtime: LoadtimeEntry | (UnmeasuredEntry & { path: string });
  assets?: { jsModule: string; wasm: Uint8Array };
}

function pausedEntry(name: string, label: string, pausedUntil: string): PausedEntry {
  console.log(` paused until ${pausedUntil}`);
  return { name, label, compilerPath: PREPARED_COMPILER_PATH, pausedUntil };
}

function failedEntry(name: string, label: string, error: unknown): FailedEntry {
  const message = String((error as Error)?.message ?? error);
  console.warn(` failed: ${message.split("\n")[0]}`);
  return { name, label, compilerPath: PREPARED_COMPILER_PATH, status: "failed", error: message };
}

/** Sizes and parse/compile times of one kernel: its JS module against its Prepared Wasm module. */
function measureSizes(name: string, label: string, jsModule: string, wasmBinary: Uint8Array): SizeEntry {
  const jsBuf = Buffer.from(jsModule, "utf8");
  const scriptSource = stripImportsAndExports(jsModule);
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

/** One playground benchmark: its kernel (the example minus `main` and the UI helpers), checked and measured. */
async function measureBenchmark(bench: BenchmarkFile): Promise<BenchmarkResult> {
  if (bench.pausedUntil) {
    const paused = pausedEntry(bench.name, bench.label, bench.pausedUntil);
    return { size: paused, loadtime: { ...paused, path: bench.path } };
  }
  const exportName = `bench_${bench.name}`;
  const exitCodeBefore = process.exitCode;
  try {
    const kernel = playgroundKernelSource(ROOT, bench.path);
    const { binary } = await compileCheckedKernel(kernel, exportName, bench.path);
    const jsModule = stripTypes(kernel);
    return {
      size: measureSizes(bench.name, bench.label, jsModule, binary),
      loadtime: {
        name: bench.name,
        label: bench.label,
        path: bench.path,
        exportName,
        jsUrl: `loadtime/${bench.name}.mjs`,
        wasmUrl: `loadtime/${bench.name}.wasm`,
        compilerPath: PREPARED_COMPILER_PATH,
        wasmOptimized: true,
        wasmOptimizeLevel: PLAYGROUND_WASM_OPTIMIZE_LEVEL,
      },
      assets: { jsModule, wasm: binary },
    };
  } catch (error) {
    // Binaryen's Emscripten runtime sets process.exitCode when wasm-opt aborts. This row reports the abort, so the
    // abort alone must not fail the run.
    process.exitCode = exitCodeBefore;
    const failed = failedEntry(bench.name, bench.label, error);
    return { size: failed, loadtime: { ...failed, path: bench.path } };
  }
}

function writeJson(paths: string[], document: unknown) {
  for (const file of paths) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(document, null, 2) + "\n");
  }
}

/**
 * Replace the published artifacts with this run's. Only called once every row is built, so an interrupted build
 * leaves the previous artifacts in place. The loadtime directory holds exactly this run's assets (the lifecycle
 * validator checks the set), and is written before the JSON that names those assets: a write that stops part way
 * leaves the previous manifest, which the validator then rejects against the new asset set, never a manifest that
 * names assets which are not there.
 */
function writeArtifacts(howItWorks: Record<string, PausedEntry>, results: BenchmarkResult[]) {
  const runtimeSource = `${fs.readFileSync(HOST_FREE_RUNTIME_PATH, "utf8")}\n${LOADTIME_OPTIMIZER_SOURCE}`;
  for (const dir of [LOADTIME_RESULTS_DIR, LOADTIME_PUBLIC_DIR]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const { loadtime, assets } of results) {
      if (!assets) continue;
      fs.writeFileSync(path.join(dir, `${loadtime.name}.mjs`), assets.jsModule);
      fs.writeFileSync(path.join(dir, `${loadtime.name}.wasm`), assets.wasm);
    }
    fs.writeFileSync(path.join(dir, "runtime.js"), runtimeSource);
    // The results copy is committed (benchmark-refresh.yml); the public copy is a gitignored build output that only
    // the Vite dev server needs (#6796).
    fs.copyFileSync(BINARYEN_BUNDLE_PATH, path.join(dir, "binaryen.js"));
  }
  const timestamp = new Date().toISOString();
  writeJson([RESULTS_PATH, PUBLIC_PATH], { timestamp, howItWorks, benchmarks: results.map((result) => result.size) });
  writeJson([LOADTIME_RESULTS_PATH, LOADTIME_PUBLIC_PATH], {
    timestamp,
    benchmarks: results.map((result) => result.loadtime),
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

console.log("Generating size benchmarks...\n");
console.log("How-it-works snippets:");
process.stdout.write("  fib ...");
const fibEntry = pausedEntry("fib", "fibonacci", HOW_FIB_PAUSED_UNTIL);
process.stdout.write("  dom ...");
const domEntry = pausedEntry("dom", "DOM append", DOM_PAUSED_UNTIL);

console.log("\nPlayground benchmarks:");
const results: BenchmarkResult[] = [];
for (const bench of BENCHMARKS) {
  process.stdout.write(`  ${bench.name} ...`);
  results.push(await measureBenchmark(bench));
}

writeArtifacts({ fib: fibEntry, dom: domEntry }, results);
console.log(`\nWrote ${RESULTS_PATH} and ${LOADTIME_RESULTS_PATH}, with copies and loadtime assets for the site`);
