/**
 * Benchmark harness for js2wasm.
 *
 * Compares three strategies (#8054: every Wasm lane compiles on the Prepared whole-program path):
 *   1. Pure JS          — the def's JS baseline
 *   2. Wasm GC-native   — Prepared `standalone` (WasmGC, no host)
 *   3. Wasm linear      — Prepared `linear` (linear memory, no host)
 *
 * The `host-call` lane ended with the JS-host sunset (#8054); its history stays in `history.json`.
 *
 * Usage:
 *   npx tsx benchmarks/run.ts [--suite strings|arrays|dom|mixed] [--filter name]
 */

import { abortSiteOf } from "../scripts/lib/wasm-exn-render.mjs";
import {
  compilePreparedBenchmark,
  PREPARED_COMPILER_PATH,
  type PreparedBenchmarkBinary,
  type PreparedBenchmarkBuild,
  type PreparedBenchmarkTarget,
  stripTypes,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.js";
import { ts } from "../src/ts-api.js";
import { addColdTimes } from "./cold-times.js";
import { calibrateBenchmarkBatchSize, timeBenchmarkBatch } from "./timing.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export const ALL_STRATEGIES = ["js", "gc-native", "linear-memory"] as const;

export type Strategy = (typeof ALL_STRATEGIES)[number];

export function isStrategy(value: string): value is Strategy {
  return (ALL_STRATEGIES as readonly string[]).includes(value);
}

/**
 * Which stage of {@link runStrategy} a failure came from.
 *
 * `"cross-lane"` (#3898) is not an exception at all — the lane ran fine, it just
 * computed a different answer than the JS baseline. It is recorded through the
 * same failed-row channel (#3904) because the alternative, dropping the row, is
 * indistinguishable from "deliberately not applicable" in `latest.json`.
 */
export type FailurePhase = "setup" | "warmup" | "calibration" | "mid-loop" | "cross-lane";

export interface BenchmarkResult {
  name: string;
  strategy: Strategy;
  iterations: number;
  batchSize: number;
  totalMs: number;
  avgMs: number;
  medianMs: number;
  p95Ms: number;
  /** (#9435) A fresh process, from the module bytes or the program text to the first result. */
  coldMs?: number;
  binarySize?: number;
  /** (#8054) The Prepared compile alone; wasm-opt is `optimizeMs`. Before the switch this was one figure for both. */
  compileMs?: number;
  /** (#8054) wasm-opt on the emitted binary. */
  optimizeMs?: number;
  /** Primitive operations performed by one `run()` call, if the def declares it (#3898). */
  opsPerCall?: number;
  /** `medianMs` expressed per declared operation, in nanoseconds (#3898). */
  nsPerOp?: number;
  /** Floor `nsPerOp` was checked against (#3898). */
  minNsPerOp?: number;
  /**
   * Set by `report.ts` when `nsPerOp` is physically impossible — the lane is not
   * published as a valid comparison (#3898).
   */
  implausible?: boolean;
  /**
   * (#3904) Present and `"failed"` when the strategy errored instead of
   * producing timings. Timing fields are all `0` on such a row — every
   * consumer must skip them via {@link isMeasured}.
   *
   * A strategy listed in `BenchmarkDef.skip` is NOT recorded at all: an
   * absent row means "deliberately not applicable" and a `status: "failed"`
   * row means "this lane is broken". Before this existed, both looked
   * identical in `latest.json` (the row was simply missing), which is how the
   * four `dom/*` benchmarks shipped a JS-only chart for months.
   */
  status?: "failed";
  /** (#3904) First line of the error that made this strategy fail. */
  error?: string;
  /** (#3904) Stage the failure came from. */
  failedPhase?: FailurePhase;
  /** (#8054) The compile path a Wasm row was built on; absent on the `js` row, which compiles nothing. */
  compilerPath?: typeof PREPARED_COMPILER_PATH;
  /**
   * (#8054) Present on a Wasm row of a series that is paused until the named issue lands, e.g. `"#8053"` for the
   * DOM series. Like a failed row it carries no timings; unlike one, nothing is broken: the lane waits for a
   * capability.
   */
  pausedUntil?: string;
}

/**
 * True when a row carries real timings. Failed rows are placeholders whose
 * numeric fields are all zero — never feed them to a median/ratio/winner
 * computation.
 *
 * This is also the exemption the #3898 plausibility guard needs: a failed row
 * has `medianMs === 0` and therefore an implied cost of 0 ns/op, which would
 * trip the floor on every failure and report a broken lane as a hoisted one.
 * "No measurement" and "an impossible measurement" are different diagnoses.
 */
export function isMeasured(r: BenchmarkResult): boolean {
  return r.status !== "failed" && r.pausedUntil === undefined;
}

export interface BenchmarkDef {
  name: string;
  /**
   * TypeScript source exporting a `run` function (no args, returns void | number). The Wasm lanes measure the
   * ECMAScript it denotes: the types are stripped and the JS sits behind a typed `run(): number` entry (#8054).
   */
  source: string;
  /** Number of timed iterations (default 100). */
  iterations?: number;
  /** Warmup iterations (default 5). */
  warmup?: number;
  /**
   * JS-equivalent function to benchmark as baseline.
   *
   * It SHOULD return an accumulator folding in every iteration (#3898): the
   * harness cross-checks that value against the Wasm `run()` return value, and
   * `report.ts` uses it to prove both lanes did the same work.
   */
  js: () => number | void;
  /**
   * Number of primitive operations one `run()` call performs (e.g. 1000
   * `indexOf` calls). Feeds the plausibility guard in `report.ts` (#3898):
   * a lane reporting under ~1 ns per operation is not measuring the work it
   * claims to measure and must not be published as a valid comparison.
   */
  opsPerCall?: number;
  /**
   * Benchmark-specific lower bound on the cost of one operation, in
   * nanoseconds, when more is known than the general ~1 ns floor (#3898). It
   * replaces that floor, so it can also be lower (#9171).
   *
   * The universal floor alone would not have caught this bug: the hoisted
   * `string/indexOf` baseline reported 1.56 ns/op, which clears 1 ns. But an
   * `indexOf` that scans several characters and allocates nothing still cannot
   * retire in 1.56 ns, and the honest measurement is ~33 ns. Set this to a
   * value comfortably below the honest cost (roughly a quarter of it) so a
   * faster machine cannot trip it, while a collapsed loop — which is 20x+
   * faster, not 4x — always does.
   */
  minNsPerOp?: number;
  /**
   * Strategies that are deliberately not applicable to this benchmark.
   * Skipped strategies produce no row at all; a strategy that *fails* produces
   * a `status: "failed"` row instead (#3904).
   */
  skip?: Strategy[];
  /**
   * (#8054) The Wasm lanes of this def wait for the named issue (the DOM series for #8053): each non-skipped Wasm
   * strategy records a `pausedUntil` row instead of compiling.
   */
  pausedUntil?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function median(sorted: number[]): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)]!;
}

/**
 * (#3904) Record a strategy failure as a first-class result row instead of
 * dropping it. The stderr line is kept for the interactive run; the returned
 * row is what makes the failure survive into `latest.json` so the published
 * page — and the next person reading it — can tell a broken lane from an
 * inapplicable one without re-running the suite by hand.
 */
function failedRow(name: string, strategy: Strategy, phase: FailurePhase, message: string): BenchmarkResult {
  return {
    name,
    strategy,
    iterations: 0,
    batchSize: 0,
    totalMs: 0,
    avgMs: 0,
    medianMs: 0,
    p95Ms: 0,
    status: "failed",
    error: message,
    failedPhase: phase,
    ...compilerPathOf(strategy),
  };
}

function failedResult(
  name: string,
  strategy: Strategy,
  phase: FailurePhase,
  err: unknown,
  wasm?: { instance: WebAssembly.Instance; build: PreparedBenchmarkBinary },
): BenchmarkResult {
  const raw = err instanceof Error ? err.message : String(err);
  // (#7486) A trap at a run-time abort site names the dynamic operation the Prepared path could not perform.
  const site = wasm && abortSiteOf(wasm.instance, wasm.build.abortSites);
  const message = (raw.split("\n")[0] ?? raw) + (site ? ` (abort site in ${site.name}: ${site.detail})` : "");
  // Preserve the historical stderr wording so existing greps keep matching.
  const phaseNote = phase === "setup" ? "" : phase === "warmup" ? " (runtime)" : ` (runtime, ${phase})`;
  process.stderr.write(`\n    [${strategy} skipped${phaseNote}: ${message}]\n`);
  return failedRow(name, strategy, phase, message);
}

/** (#8054) Every Wasm row names the path it was compiled on; the `js` row compiles nothing. */
function compilerPathOf(strategy: Strategy): Pick<BenchmarkResult, "compilerPath"> {
  return strategy === "js" ? {} : { compilerPath: PREPARED_COMPILER_PATH };
}

/** (#8054) A Wasm row of a paused series: no timings, and no failure either. */
function pausedRow(name: string, strategy: Strategy, pausedUntil: string): BenchmarkResult {
  process.stderr.write(`\n    [${strategy} paused until ${pausedUntil}]\n`);
  return {
    name,
    strategy,
    iterations: 0,
    batchSize: 0,
    totalMs: 0,
    avgMs: 0,
    medianMs: 0,
    p95Ms: 0,
    pausedUntil,
    ...compilerPathOf(strategy),
  };
}

// ---------------------------------------------------------------------------
// Compilation cache
// ---------------------------------------------------------------------------

const PREPARED_TARGET: Record<Exclude<Strategy, "js">, PreparedBenchmarkTarget> = {
  "gc-native": "standalone",
  "linear-memory": "linear",
};

/** Results, never rejected promises: `compilePreparedBenchmark` reports a throw as a refusal. */
const compileCache = new Map<string, Promise<PreparedBenchmarkBuild>>();

/** The def's workload as JS behind a typed `run(): number` entry. */
const defProgram = (source: string) => typedEntryProgram(stripTypes(source), [{ name: "run", arity: 0 }]);

/** The def's program, compiled once per target. */
function compileDef(source: string, target: PreparedBenchmarkTarget): Promise<PreparedBenchmarkBuild> {
  const key = `${target}:${source}`;
  let build = compileCache.get(key);
  if (!build) {
    build = compilePreparedBenchmark(defProgram(source), { target, optimizeLevel: 4 });
    compileCache.set(key, build);
  }
  return build;
}

/** Cold times of the lanes that ran warm: a failed or paused lane has none. */
async function measureColdRows(def: BenchmarkDef, results: BenchmarkResult[]): Promise<void> {
  const measured = results.filter(isMeasured);
  const js = measured.find((row) => row.strategy === "js");
  const wasm = measured.flatMap((row) =>
    row.strategy === "js" ? [] : [{ row, target: PREPARED_TARGET[row.strategy] }],
  );
  const builds = wasm.map(async ({ row, target }) => ({ row, build: await compileDef(def.source, target) }));
  await addColdTimes(defProgram(def.source), js, await Promise.all(builds));
}

/** Per source, the verdict of {@link nonNumericSourceResult}: the JS workload runs once, not once per Wasm lane. */
const sourceCheckCache = new Map<string, string | null>();

/**
 * Why the def's workload cannot stand behind the typed entry's `Number(...)`, or null when it can. The workload is
 * run once as JS: a number, or nothing for a workload run for its effect, passes; a string or an object would come
 * out of the Wasm lane coerced, and the cross-lane check (#3898) would compare the coerced value.
 */
function nonNumericSourceResult(source: string): string | null {
  let verdict = sourceCheckCache.get(source);
  if (verdict === undefined) {
    verdict = checkSourceResult(source);
    sourceCheckCache.set(source, verdict);
  }
  return verdict;
}

function checkSourceResult(source: string): string | null {
  try {
    const commonJs = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports: { run?: () => unknown } = {};
    new Function("exports", commonJs)(exports);
    const value = exports.run?.();
    if (value === undefined || typeof value === "number") return null;
    return `JS source check: run() returns a ${value === null ? "null" : typeof value}, which the typed entry would coerce with Number(...)`;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `JS source check: ${message.split("\n")[0] ?? message}`;
  }
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

/**
 * Cross-lane result assertion (#3898).
 *
 * The JS baseline and the Wasm `source` are supposed to be two implementations
 * of the *same* computation. If they disagree, whatever the page publishes as
 * "JS vs Wasm" is comparing two different workloads — which is exactly how the
 * hoisted string baselines went unnoticed for so long. Report it loudly and
 * refuse to publish the lane rather than publishing a meaningless ratio.
 *
 * Returns the mismatch message, or `null` when the two lanes agree (or when
 * either side declines to return a number, which is the pre-#3898 shape).
 */
function checkSameResult(name: string, strategy: Strategy, jsResult: unknown, wasmResult: unknown): string | null {
  if (typeof jsResult !== "number" || typeof wasmResult !== "number") return null;
  if (Object.is(jsResult, wasmResult)) return null;

  process.stderr.write(
    `\n` +
      `  !! CROSS-LANE MISMATCH in "${name}" [${strategy}]\n` +
      `     js baseline returned ${jsResult}, wasm run() returned ${wasmResult}.\n` +
      `     The two lanes are not computing the same thing; refusing to publish\n` +
      `     this comparison (#3898).\n`,
  );
  process.exitCode = 1;
  return `cross-lane mismatch: js baseline returned ${jsResult}, wasm run() returned ${wasmResult}`;
}

async function runStrategy(
  def: BenchmarkDef,
  strategy: Strategy,
  jsReference: unknown,
): Promise<BenchmarkResult | null> {
  if (def.skip?.includes(strategy)) return null;

  const iterations = def.iterations ?? 100;
  const warmup = def.warmup ?? 5;
  const timings: number[] = [];

  let fn: () => unknown;
  let binarySize: number | undefined;
  let compileMs: number | undefined;
  let optimizeMs: number | undefined;
  let wasm: { instance: WebAssembly.Instance; build: PreparedBenchmarkBinary } | undefined;

  if (strategy === "js") {
    fn = def.js;
  } else if (def.pausedUntil) {
    return pausedRow(def.name, strategy, def.pausedUntil);
  } else {
    let build: PreparedBenchmarkBuild | undefined;
    let instance: WebAssembly.Instance | undefined;
    try {
      build = await compileDef(def.source, PREPARED_TARGET[strategy]);
      if (!build.ok) return failedResult(def.name, strategy, "setup", `${build.stage}: ${build.error}`);
      const nonNumeric = nonNumericSourceResult(def.source);
      if (nonNumeric) return failedResult(def.name, strategy, "setup", nonNumeric);
      if (build.optimizeWarning) process.stderr.write(`\n    [${strategy} unoptimized: ${build.optimizeWarning}]\n`);
      binarySize = build.binary.byteLength;
      compileMs = build.compileMs;
      optimizeMs = build.optimizeMs;
      ({ instance } = await WebAssembly.instantiate(build.binary as BufferSource, {}));
      const exports = instance.exports as Record<string, Function>;
      exports.__module_init?.();
      const run = exports.run;
      if (!run) throw new Error(`No "run" export in ${strategy} module for "${def.name}"`);
      fn = run as () => unknown;
      wasm = { instance, build };
    } catch (err) {
      return failedResult(def.name, strategy, "setup", err, instance && build?.ok ? { instance, build } : undefined);
    }
  }

  // Warmup
  let lastResult: unknown;
  try {
    for (let i = 0; i < warmup; i++) lastResult = fn();
  } catch (err) {
    return failedResult(def.name, strategy, "warmup", err, wasm);
  }

  // Cross-lane result assertion (#3898) — after warmup, before timing.
  // Recorded as a failed row, not dropped: under #3904 an absent row means
  // "deliberately not applicable", which is the opposite of what a mismatch is.
  if (strategy !== "js") {
    const mismatch = checkSameResult(def.name, strategy, jsReference, lastResult);
    if (mismatch) return failedRow(def.name, strategy, "cross-lane", mismatch);
  }

  // Linear-memory benchmarks may use a bump allocator whose state persists
  // between calls, so retain their historical single-call samples. Other
  // strategies are safe to batch: the harness already invokes each function
  // repeatedly and observes timing rather than individual return values.
  let batchSize = 1;
  try {
    if (strategy !== "linear-memory") {
      batchSize = calibrateBenchmarkBatchSize(fn);
      timeBenchmarkBatch(fn, batchSize); // warm the calibrated loop before retaining samples
    }
  } catch (err) {
    return failedResult(def.name, strategy, "calibration", err, wasm);
  }

  // Timed runs. Each entry is normalized to one benchmark call, preserving the
  // existing result units while avoiding sub-millisecond timer quantization.
  //
  // Guard the same way as warmup (#1868): a strategy can pass warmup yet trap
  // mid-loop — e.g. the linear-memory backend's bump allocator exhausts memory
  // after many `split`/concat iterations, surfacing as a `memory access out of
  // bounds` RuntimeError. Whether that trap lands in warmup (caught) or in a
  // later timed iteration is non-deterministic across V8 versions, so an
  // unguarded timed loop made the whole benchmark suite abort fatally on CI
  // (Node 26) while passing locally (Node 25). Catching it here downgrades a
  // mid-run trap to a skipped strategy, matching warmup's behaviour.
  try {
    for (let i = 0; i < iterations; i++) {
      timings.push(timeBenchmarkBatch(fn, batchSize) / batchSize);
    }
  } catch (err) {
    return failedResult(def.name, strategy, "mid-loop", err, wasm);
  }

  timings.sort((a, b) => a - b);
  const totalMs = timings.reduce((s, t) => s + t, 0);
  const medianMs = median(timings);

  return {
    name: def.name,
    strategy,
    iterations,
    batchSize,
    totalMs,
    avgMs: totalMs / iterations,
    medianMs,
    p95Ms: percentile(timings, 95),
    binarySize,
    compileMs,
    optimizeMs,
    opsPerCall: def.opsPerCall,
    nsPerOp: def.opsPerCall ? (medianMs * 1e6) / def.opsPerCall : undefined,
    minNsPerOp: def.minNsPerOp,
    ...compilerPathOf(strategy),
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function runBenchmark(
  def: BenchmarkDef,
  strategies: readonly Strategy[] = ALL_STRATEGIES,
): Promise<BenchmarkResult[]> {
  const results: BenchmarkResult[] = [];

  // Reference value for the cross-lane assertion (#3898). Computed once, outside
  // the timed region, so a throwing baseline cannot abort the whole suite.
  let jsReference: unknown;
  try {
    jsReference = def.js();
  } catch {
    jsReference = undefined;
  }

  for (const s of strategies) {
    const r = await runStrategy(def, s, jsReference);
    if (r) results.push(r);
  }
  return results;
}

export async function runSuite(
  name: string,
  defs: BenchmarkDef[],
  strategies: readonly Strategy[] = ALL_STRATEGIES,
): Promise<BenchmarkResult[]> {
  console.log(`\n=== Suite: ${name} ===\n`);
  const all: BenchmarkResult[] = [];

  for (const def of defs) {
    process.stdout.write(`  ${def.name} ...`);
    const results = await runBenchmark(def, strategies);
    await measureColdRows(def, results);
    all.push(...results);

    // Inline summary
    const cols = results.map((r) =>
      isMeasured(r)
        ? `${r.strategy}: ${r.medianMs.toFixed(3)}ms, cold ${r.coldMs?.toFixed(2) ?? "-"}ms`
        : `${r.strategy}: ${r.pausedUntil ? `paused until ${r.pausedUntil}` : "FAILED"}`,
    );
    console.log(` ${cols.join("  |  ")}`);
  }

  return all;
}
