/**
 * Shared infrastructure for test262 vitest chunks.
 *
 * Unified fork architecture: each it() sends source to a pool of fork
 * processes. Each fork compiles + executes the test in one process, then
 * sends back just the result. No binaries over IPC, no disk I/O in the
 * critical path. Forks self-manage memory (GC + compiler recreation).
 *
 * Vitest runs chunks sequentially; fork dies between chunks for full
 * memory reclaim of the vitest process itself.
 */
import { test262ResultPrefix } from "../scripts/test262-lane.mjs";
import { requireTest262CompilerPath, test262CacheDirectoryName } from "../scripts/test262-compiler-path.mjs";
import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join, relative } from "path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { CompilerPool, test262CompilerResultMetadata, type TestResult } from "../scripts/compiler-pool.js";
// (#5353) ONE Temporal gate across every lane — see scripts/test262-temporal.mjs.
import { test262OracleLane } from "../scripts/test262-harness-cache.mjs";
import { test262NeedsTemporalGlobal, test262TemporalLaneEnabled } from "../scripts/test262-temporal.mjs";
// oracle-version-exempt: #5215 changes callback-completeness evidence only; Test262 scoring is unchanged.
import { negativeCompileErrorMatches, negativeCompileSucceededVerdict } from "../scripts/negative-verdict.mjs";
import { runtimeNegativeThrowAccepted } from "../scripts/test262-runtime-verdict.mjs";
import { readThrownValue } from "../scripts/lib/wasm-exn-render.mjs";
import { drainAndCaptureNativeStdout, linkedPeerExports } from "../scripts/test262-native-drain.mjs";
import { runsPreparedSelfChecks, runWithPreparedSelfCheckSample } from "../scripts/test262-prepared-self-checks.mjs";
import { resolveTest262PoolSize } from "../scripts/test262-concurrency.mjs";
import { getTest262ShardCompletionPath } from "../scripts/validate-test262-completeness.mjs";
import { discoverFixtureGraph, hasSelfModuleImport } from "../scripts/test262-fixture-graph.mjs";
// (#4162) ONE import-object finaliser, shared with scripts/test262-worker.mjs
// and tests/test262-runner.ts.
import { instantiateTest262Module, TEST262_DYNAMIC_CODE_POLICY } from "../scripts/test262-import-object.mjs";
import { isPoisonCompileError } from "../scripts/test262-poison-error.mjs";
import { isRecordedVerdictSentinel } from "../scripts/verdict-once.mjs";
import { findNthAssert } from "./test262-assert-locator.js";
import {
  classifyTestScope,
  createTestSandbox,
  discoverTest262TestFiles,
  extractWasmExceptionMessage,
  getTest262ExactManifestFile,
  isModuleGoal,
  isScriptGoal,
  matchesPathFilter,
  parseMeta,
  shouldSkip,
  standaloneHostImportError,
  test262FixtureRelativePath,
  type Test262Scope,
} from "./test262-runner.js";
import { createTest262Recorder, metadataFromImports, type RecordMetadata, RUN_TIMESTAMP } from "./test262-recorder.js";
import { assembleOriginalHarness, assembleNativeHarness, assembleLinkedHarness } from "./test262-original-harness.js";

// Prevent unhandled Promise rejections from crashing the vitest fork.
process.on("unhandledRejection", () => {});

// Lazy-load compileMulti and buildImports only when needed (FIXTURE tests)
let _compileMulti: typeof import("../src/index.js").compileMulti | null = null;
async function getCompileMulti() {
  if (!_compileMulti) {
    const mod = await import("../src/index.js");
    _compileMulti = mod.compileMulti;
  }
  return _compileMulti;
}

let _buildImports: typeof import("../src/runtime.js").buildImports | null = null;
async function getBuildImports() {
  if (!_buildImports) {
    const mod = await import("../src/runtime.js");
    _buildImports = mod.buildImports;
  }
  return _buildImports;
}

/** Provenance prefix for this lane's runtime-eval tier announcement (#2928 E7). */
const RUNTIME_EVAL_PROVIDER_LABEL = "test262-fixture";

function resolveFixtureGraph(source: string, testRelativePath: string) {
  return discoverFixtureGraph(testRelativePath, source);
}

// ── Slow-test priority map ─────────────────────────────────────────
// Maps test path (relative to test262/, e.g. "test/built-ins/Array/.../foo.js")
// to its measured compile+exec wall time in ms for the active target. Used
// inside `runTest262Chunk` to assign tests to weighted shards and then sort
// each shard's test list by descending duration so the slow tests run FIRST.
// Tests absent from the map get `DEFAULT_TEST_WEIGHT_MS` for shard assignment
// and sort behind the timed ones.
//
// Sources: tests/test262-slow-tests.json for JS-host, with target-specific
// overrides such as tests/test262-slow-tests-standalone.json when available.
function slowTestPathCandidates(): string[] {
  const target = process.env.TEST262_TARGET;
  const dir = import.meta.dirname ?? ".";
  const candidates: string[] = [];
  if (target && target !== "gc") candidates.push(join(dir, `test262-slow-tests-${target}.json`));
  candidates.push(join(dir, "test262-slow-tests.json"));
  return candidates;
}

const slowTestDurationMs: Map<string, number> = (() => {
  for (const path of slowTestPathCandidates()) {
    if (!existsSync(path)) continue;
    try {
      const raw = readFileSync(path, "utf-8");
      const doc = JSON.parse(raw) as { tests?: Record<string, number> };
      const map = new Map<string, number>();
      for (const [k, v] of Object.entries(doc.tests ?? {})) {
        if (typeof v === "number" && v > 0) map.set(k, v);
      }
      return map;
    } catch {
      // Try the next candidate; a broken target-specific file should not keep
      // the runner from falling back to the host timing map.
    }
  }
  return new Map();
})();
const parsedDefaultTestWeightMs = parseInt(process.env.TEST262_DEFAULT_TEST_WEIGHT_MS || "250", 10);
const DEFAULT_TEST_WEIGHT_MS = Number.isFinite(parsedDefaultTestWeightMs)
  ? Math.max(1, parsedDefaultTestWeightMs)
  : 250;

// ── Cache setup (for disk cache side-effect) ───────────────────────

const TEST262_COMPILER_PATH = requireTest262CompilerPath(process.env.TEST262_COMPILER_PATH);
const REQUIRED_PREPARED = TEST262_COMPILER_PATH === "ir";
const REQUIRED_REQUEST = { kind: "prepared-program-required", version: 1 } as const;
const CACHE_DIR = join(import.meta.dirname ?? ".", "..", test262CacheDirectoryName(TEST262_COMPILER_PATH));
if (!REQUIRED_PREPARED) mkdirSync(CACHE_DIR, { recursive: true });

function buildCompilerHash(): string {
  const h = createHash("md5");
  const root = join(import.meta.dirname ?? ".", "..");
  try {
    h.update(readFileSync(join(root, "scripts", "compiler-bundle.mjs")));
  } catch {
    h.update("no-bundle");
  }
  try {
    h.update(readFileSync(join(import.meta.dirname ?? ".", "test262-runner.ts")));
  } catch {
    h.update("no-runner");
  }
  try {
    h.update(readFileSync(join(root, "src", "runtime.ts")));
  } catch {
    h.update("no-runtime");
  }
  return h.digest("hex").slice(0, 12);
}

const compilerHash = buildCompilerHash();

type Test262CompileTarget = "gc" | "linear" | "wasi" | "standalone";

function parseTest262Target(): Test262CompileTarget | undefined {
  const raw = process.env.TEST262_TARGET;
  if (raw === "linear" || raw === "wasi" || raw === "standalone") return raw;
  return undefined;
}

const TEST262_TARGET = parseTest262Target();

// #3462 — oracle LANE selection (the #3450 hybrid two-oracle pipeline). Two
// oracles run under the same `ORACLE_VERSION`:
//   - HONEST in-wasm v8 (the default) — host + standalone, the published number;
//   - FAST native-harness (host lane ONLY) — the merge-gate oracle sr-3461 wires
//     behind `TEST262_ORACLE_MODE=fast` in the worker (harness runs natively,
//     body-only wasm compile). We read the SAME pinned env var + the target here
//     to stamp each result row's lane, so `diff-test262` can refuse to compare a
//     fast candidate against the honest baseline (and vice-versa).
//
// The "host" lane is the JS-host default (no TEST262_TARGET → gc/js-string). The
// native harness needs a JS host to run assert.js/sta.js natively, so it applies
// ONLY there: standalone (and linear/wasi) can never host-exec the harness, so
// they stay HONEST v8 even inside a fast-mode merge_group run. This mirrors the
// worker's own rule (sr-3461): standalone target NEVER sets `nativeHarness`.
const TEST262_ORACLE_MODE = process.env.TEST262_ORACLE_MODE;
// (#6723 P2) `TEST262_STANDALONE_LINKED=1` admits the linked arm on the
// standalone target (shadow measurement only); unset => the host-only gate.
const ORACLE_LANE = REQUIRED_PREPARED
  ? "honest"
  : test262OracleLane({
      oracleMode: TEST262_ORACLE_MODE,
      target: TEST262_TARGET,
      standaloneLinked: process.env.TEST262_STANDALONE_LINKED,
    });

// (#3451 slice 3) Linked-harness shadow oracle — the harness prefix is compiled
// ONCE per include-set into a separate provider module (#2527) and each body is
// compiled against it, 30-96 ms instead of 600-1,400 ms. NON-AUTHORITATIVE: it
// never promotes a baseline, and `diff-test262` refuses to compare it against an
// honest one, exactly as for `fast-nativeharness`.
//
// Host lane only, for the same reason the native-harness oracle is: the provider
// crosses its values through the JS host bridge, which a standalone/WASI binary
// does not have. Absent flag ⇒ byte-identical honest behaviour.
const LINKED_HARNESS_ORACLE = ORACLE_LANE === "linked-harness";

// (#5383 S3) May this lane link the compiled `Temporal` provider (#4628)?
// Read ONCE — it consults the pre-warm stamp on disk, and the answer is a
// property of the run, not of a row. See scripts/test262-temporal.mjs.
const TEMPORAL_LANE_ENABLED = !REQUIRED_PREPARED && test262TemporalLaneEnabled(TEST262_TARGET);

// (#3461) Fast native-harness oracle — the execution side of the fast lane that
// #3462 stamps above. Active ONLY when `TEST262_ORACLE_MODE=fast` AND the run is
// the HOST lane (`TEST262_TARGET` undefined — WasmGC + JS host). Standalone/
// linear/wasi cannot host-execute the harness (they forbid host imports), so they
// always use the honest whole-assembly v8 oracle regardless of the flag — exactly
// the condition captured by `ORACLE_LANE === "fast-nativeharness"`. Absent flag ⇒
// honest path, byte-identical to today (AC#2).
const NATIVE_HARNESS_ORACLE = ORACLE_LANE === "fast-nativeharness";

function getCachePaths(wrappedSource: string): { wasmPath: string; metaPath: string } {
  const hash = createHash("md5")
    .update(wrappedSource)
    .update(compilerHash)
    .update(TEST262_TARGET ?? "gc")
    .digest("hex");
  return {
    wasmPath: join(CACHE_DIR, `${hash}.wasm`),
    metaPath: join(CACHE_DIR, `${hash}.json`),
  };
}

// ── Pool setup ─────────────────────────────────────────────────────

const POOL_SIZE = resolveTest262PoolSize(process.env);

// (#2928 E6) Per-test vitest timeout. The 90s default measures POOL-QUEUE WAIT
// as well as the test's own run: when a slow cluster occupies every pool worker
// (e.g. interpreter-linked eval tests hitting the 30s pool timeout back to
// back), queued tests blow this limit and vitest kills them WITHOUT a jsonl
// row — the run silently under-reports its own denominator (measured: 202 of
// 816 eval-code rows missing at 2 workers). Raise via env for slow-cluster
// sweeps. The IR path's default stands above its own compile ceiling (#8908).
const IT_TIMEOUT_MS = parseInt(process.env.TEST262_IT_TIMEOUT_MS || (REQUIRED_PREPARED ? "300000" : "90000"), 10);

let pool: CompilerPool | null = null;

// ── Compile-timeout retry (#1589) ──────────────────────────────────
// CI fork-pool contention makes tests show `compile_timeout` (30 s, exec
// 0 ms) when in isolation they pass in <300 ms. Per the #1589 investigation,
// 95/100 baseline timeouts are this kind of flake. On a `compile_timeout`
// result, we re-run the test serially (`retryTimeoutMs`). If it
// passes, we record `pass` with `retried: true`. If it still times out or
// fails, we record the (new) failure. A per-shard counter caps retries at
// MAX_RETRIES_PER_SHARD so a systemically broken pool doesn't add
// MAX_RETRIES times the ceiling of wall time.
const MAX_RETRIES_PER_SHARD = 10;
// #7537 — the per-compile ceiling. The single-worker re-check of a watched
// compile_timeout sets its own (scripts/test262-recheck.sh).
const COMPILE_TIMEOUT_MS = Number(process.env.TEST262_COMPILE_TIMEOUT_MS) || (REQUIRED_PREPARED ? 120_000 : 30_000);
// #9837 — on the IR path a program can need more than a tighter ceiling: `Intl.DateTimeFormat` in a program with a
// second realm takes 51 s alone, and beside linear memory its first run shares one ceiling with that compile. Linear
// memory keeps the tighter one: hundreds of its files time out, and each retry would hold up its shard.
const retryTimeoutMs = ({ target }: Lane): number =>
  !REQUIRED_PREPARED ? 10_000 : target === "linear" ? 40_000 : COMPILE_TIMEOUT_MS;
// Mutex (serial Promise chain) — only one retry runs at a time so retries
// are truly isolated from each other on the fork pool.
let retryMutex: Promise<void> = Promise.resolve();
function runRetrySerial<T>(fn: () => Promise<T>): Promise<T> {
  const prev = retryMutex;
  let release!: () => void;
  retryMutex = new Promise<void>((r) => {
    release = r;
  });
  return prev.then(fn).finally(() => release());
}

// ── Lanes ───────────────────────────────────────────────────────────

/** One target of the run: its rows, and its own budget of repeated tests. (#9904) A native program is linear memory's. */
function createLane(target: Test262CompileTarget | undefined, prefix: string, asNative = false) {
  const recorder = createTest262Recorder({
    target: target === "gc" ? undefined : target,
    compilerPath: TEST262_COMPILER_PATH,
    oracleLane: ORACLE_LANE,
    prefix,
  });
  return { target, asNative, recorder, retriesUsed: 0, poisonRetriesUsed: 0 };
}
type Lane = ReturnType<typeof createLane>;

const RESULT_PREFIX =
  process.env.TEST262_RESULT_PREFIX || test262ResultPrefix(TEST262_TARGET ?? "gc", TEST262_COMPILER_PATH);
/** (#9668) Whether the run measures linear memory too. Both targets run the program of one preparation. */
const BESIDE_LINEAR = process.env.TEST262_BESIDE_LINEAR === "1";
if (BESIDE_LINEAR && !(REQUIRED_PREPARED && TEST262_TARGET === "standalone"))
  throw new Error("TEST262_BESIDE_LINEAR needs TEST262_COMPILER_PATH=ir and TEST262_TARGET=standalone");
/** (#9904) Whether it measures the programs for linear memory as native programs too. */
const BESIDE_NATIVE = process.env.TEST262_BESIDE_NATIVE === "1";
if (BESIDE_NATIVE && !BESIDE_LINEAR) throw new Error("TEST262_BESIDE_NATIVE needs TEST262_BESIDE_LINEAR=1");
const LANES: readonly Lane[] = [
  createLane(TEST262_TARGET, RESULT_PREFIX),
  ...(BESIDE_LINEAR ? [createLane("linear", `${RESULT_PREFIX}-linear`)] : []),
  ...(BESIDE_NATIVE ? [createLane("linear", `${RESULT_PREFIX}-native`, true)] : []),
];

const combinedWorkerMetadata = new WeakMap<object, RecordMetadata>();
function baseWorkerMetadata(result: TestResult, reachedTestFallback = false): RecordMetadata {
  const owned = combinedWorkerMetadata.get(result) ?? test262CompilerResultMetadata(result);
  return {
    ...owned,
    ...(result.imports && result.imports.length > 0 ? { imports: result.imports } : {}),
    ...(result.hostImportLeakClass ? { hostImportLeakClass: result.hostImportLeakClass } : {}),
    ...(typeof (result as { irUnits?: number }).irUnits === "number"
      ? {
          irUnits: (result as { irUnits?: number }).irUnits,
          irLegacyUnits: (result as { irLegacyUnits?: number }).irLegacyUnits,
          irDualUnits: (result as { irDualUnits?: number }).irDualUnits,
          irFallbackCodes: (result as { irFallbackCodes?: RecordMetadata["irFallbackCodes"] }).irFallbackCodes,
        }
      : {}),
    ...((result as RecordMetadata).abortBodies ? { abortBodies: (result as RecordMetadata).abortBodies } : {}),
    ...((result as { vacuous?: boolean }).vacuous ? { vacuous: true } : {}),
    ...((result as { linkedFallback?: boolean }).linkedFallback ? { linkedFallback: true } : {}),
    ...((result as { linkedFallbackReason?: string }).linkedFallbackReason
      ? { linkedFallbackReason: (result as { linkedFallbackReason?: string }).linkedFallbackReason }
      : {}),
    reachedTest: owned.frontendPathVerified === true ? false : (result.reachedTest ?? reachedTestFallback),
  };
}

// ── Assertion lookup ────────────────────────────────────────────────

function adjustErrorLines(msg: string, offset: number): string {
  if (offset === 0) return msg;
  return msg.replace(/\bL(\d+)(:\d+)?/g, (_m, line, col) => {
    const adjusted = parseInt(line, 10) - offset;
    return `L${adjusted > 0 ? adjusted : 1}${col ?? ""}`;
  });
}

// findNthAssert / extractFullAssert moved to ./test262-assert-locator (#1318):
// shared with the legacy vitest runner and unit-testable without the
// result-file side effects this module performs at import time.

// ── Test generation ─────────────────────────────────────────────────

const TEST262_ROOT = join(import.meta.dirname ?? ".", "..", "test262");

type Test262ChunkTest = {
  category: string;
  durationMs: number;
  filePath: string;
  ordinal: number;
  relPath: string;
};

type Test262ChunkBin = {
  tests: Test262ChunkTest[];
  weightMs: number;
};

function durationOf(relPath: string): number {
  return slowTestDurationMs.get(relPath) ?? DEFAULT_TEST_WEIGHT_MS;
}

function chooseLightestBin(bins: Test262ChunkBin[]): Test262ChunkBin {
  let best = bins[0]!;
  for (let i = 1; i < bins.length; i++) {
    const candidate = bins[i]!;
    if (
      candidate.weightMs < best.weightMs ||
      (candidate.weightMs === best.weightMs && candidate.tests.length < best.tests.length)
    ) {
      best = candidate;
    }
  }
  return best;
}

function assignBalancedChunk(tests: Test262ChunkTest[], chunkIndex: number, totalChunks: number) {
  const bins = Array.from({ length: totalChunks }, () => ({
    tests: [] as Test262ChunkTest[],
    weightMs: 0,
  }));
  const weighted = [...tests].sort((a, b) => b.durationMs - a.durationMs || a.ordinal - b.ordinal);

  for (const test of weighted) {
    const bin = chooseLightestBin(bins);
    bin.tests.push(test);
    bin.weightMs += test.durationMs;
  }

  return bins[chunkIndex]!;
}

type WorkerOptions = Omit<NonNullable<Parameters<CompilerPool["runTest"]>[1]>, "target" | "asNative">;

/**
 * (#9668) The programs of one test in a run that measures linear memory too. All lanes ask for the same ones, by their
 * label; the first to ask starts a program for all, and the others find their results here.
 */
class SharedPrograms {
  readonly #started = new Map<string, ReturnType<CompilerPool["runTestBesideLinear"]>>();

  run({ target, asNative }: Lane, source: string, opts: WorkerOptions, timeoutMs: number): Promise<TestResult> {
    const key = `${opts.label} ${opts.preparedSelfChecks}`;
    const results = this.#started.get(key) ?? pool!.runTestBesideLinear(source, opts, timeoutMs, BESIDE_NATIVE);
    this.#started.set(key, results);
    if (asNative) return results.native!;
    return target === "linear" ? results.linear : results.standalone;
  }
}

interface FileRun {
  readonly test: Test262ChunkTest;
  readonly lane: Lane;
  readonly exactManifestFile: ReturnType<typeof getTest262ExactManifestFile>;
  readonly includeProposals: boolean;
  /** Called for a test outside the run's scope, which gets no row. */
  readonly excluded: (scope: Test262Scope) => void;
  readonly programs: SharedPrograms | undefined;
}

interface FixtureGraphRun {
  readonly source: string;
  readonly fixtureGraph: ReturnType<typeof resolveFixtureGraph>;
  readonly target: Lane["target"];
  readonly goal: { readonly inferModuleStrictArguments: boolean; readonly scriptGoal: boolean };
  readonly negative: ReturnType<typeof parseMeta>["negative"];
  readonly isAsync: boolean;
  /** Writes the row of the test, and throws for every verdict but a pass. */
  readonly record: (status: string, error: string | undefined, metadata: RecordMetadata) => void;
}

/** A test with static fixtures, off the IR path: such tests are rare, so they compile and run in this process. */
async function runFixtureGraphInProcess({
  source,
  fixtureGraph,
  target,
  goal,
  negative,
  isAsync,
  record,
}: FixtureGraphRun): Promise<void> {
  const isRuntimeNegative = negative?.phase === "runtime";
  const isNegative = negative !== undefined && !isRuntimeNegative;
  try {
    if (Object.prototype.hasOwnProperty.call(fixtureGraph.fixtureFiles, fixtureGraph.entryFile)) {
      throw new Error(`fixture graph collides with entry file: ${fixtureGraph.entryFile}`);
    }
    const vfiles: Record<string, string> = {
      ...fixtureGraph.fixtureFiles,
      [fixtureGraph.entryFile]: source,
    };
    const multiCompile = await getCompileMulti();
    const result = await multiCompile(vfiles, fixtureGraph.entryFile, {
      skipSemanticDiagnostics: true,
      // #6776: this path instantiates and classifies the bytes itself; the library default would turn the negative-test arm's compile failure into an incidental pass (see #2920).
      validate: false,
      target: target,
      ...goal,
      // (#3049 C1 / #3123 / #2900) The FIXTURE compile defers
      // top-level init, exactly like the worker's single-file path
      // and the worker's own fixture-graph branch
      // (scripts/test262-worker.mjs `...deferOpt`). Without it the
      // whole harness assembly runs in the wasm `(start)` section,
      // i.e. BEFORE `setInstance(instance)` wires the
      // runtime — and own properties on function objects are not
      // yet readable, so `assert.sameValue(...)` threw
      // "sameValue is not a function" in 22 module-code tests and
      // `assert.throws` in one more. Every OTHER test in the corpus
      // already ran deferred; this branch was the lone exception,
      // which is why the whole 204-test fixture bucket looked like
      // a semantics gap. Measured effect: 31 fail→pass, 0
      // pass→fail, identical compile_error set.
      // The historical reason for omitting it — compileMulti
      // emitting a SECOND `__module_init` export (V8 "Duplicate
      // export name '__module_init'", the #2835/#2839 queue park) —
      // was fixed by #3505: the progressively accumulated
      // dependency-order initializers now retain only the FINAL
      // `__module_init` export, so the graph is fully wired before
      // that one initializer runs. Re-verified: no duplicate-export
      // CompileError across all 204 fixture-graph tests.
      deferTopLevelInit: true,
      // (#2932) Without allowJs, TypeScript excludes the `.js`
      // _FIXTURE root files from the program entirely — their
      // top-level declarations are never codegen'd and every
      // import of them resolves to null. Harness-scoped by
      // decision (lead, 2026-07-02); NOT a compiler default.
      // NEGATIVE (parse/early/resolution) tests are excluded:
      // they assert compile-time FAILURE, and allowJs suppresses
      // the syntax/type-error bail in compileMultiSource — with it
      // the invalid module "compiles", its raw top-level asserts
      // execute at instantiation, and the test records fail
      // (import-attribute-key-string-* flipped pass→fail this way).
      allowJs: !isNegative,
      // (#7453) The runtime-negative verdict reads a thrown payload's kind through `__exn_render_kind`.
      exceptionKindExport: true,
    });
    const compileRecordMetadata = metadataFromImports(result.imports, false);
    const reachedRecordMetadata = metadataFromImports(result.imports, true);
    if (!result.success || result.binary.length === 0) {
      if (isNegative) {
        const errors = result.errors.filter((error: any) => error.severity === "error");
        const detail = errors.map((error: any) => error.message).join("; ");
        const codes = errors.map((error: any) => error.code).filter(Boolean);
        if (negativeCompileErrorMatches(negative!.type, codes, detail)) {
          record("pass", undefined, compileRecordMetadata);
        } else {
          record(
            "compile_error",
            `expected ${negative!.type} but compiler rejected for an unrelated reason: ${detail || "unknown"}`,
            compileRecordMetadata,
          );
        }
      } else {
        const errMsg = result.errors.map((e: any) => `L${e.line}:${e.column} ${e.message}`).join("; ");
        record("compile_error", errMsg, compileRecordMetadata);
      }
      return;
    }
    // Execute the compiled binary in-process (fixture tests are rare,
    // in-process execution is acceptable for 172 tests).
    const hostImportError = standaloneHostImportError(target, compileRecordMetadata.imports);
    if (hostImportError) {
      record("compile_error", hostImportError, compileRecordMetadata);
      return;
    }
    const buildImports = await getBuildImports();
    let reachedFixtureTest = false;
    let fixtureInstance: WebAssembly.Instance | undefined;
    const originalHarnessNoThrow = Symbol("originalHarnessNoThrow");
    try {
      const fixtureOutput: string[] = [];
      const appendFixtureOutput = (line: string): void => {
        Reflect.defineProperty(fixtureOutput, fixtureOutput.length, {
          value: line,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      };
      const consoleProxy = {
        log: (...values: unknown[]) => appendFixtureOutput(values.map(String).join(" ")),
        error: (...values: unknown[]) => appendFixtureOutput(values.map(String).join(" ")),
        warn: (...values: unknown[]) => appendFixtureOutput(values.map(String).join(" ")),
      };
      const importObj = buildImports(result.imports, { console: consoleProxy }, result.stringPool, {
        globalSandbox: createTestSandbox(consoleProxy as unknown as Console),
        dynamicCode: TEST262_DYNAMIC_CODE_POLICY,
      });
      // (#4162) The fixture-graph lane executes in this process
      // instead of scripts/test262-worker.mjs. Both go through the
      // ONE shared instantiate seam, so a fixture that merely
      // mentions eval/new Function links the same provider tier the
      // worker would give it — a fresh instance per test, so
      // interpreter globals never leak between fixtures.
      const instance = await instantiateTest262Module(result.binary, importObj as any, {
        target,
        providerLabel: RUNTIME_EVAL_PROVIDER_LABEL,
      });
      fixtureInstance = instance;
      (importObj as any).setInstance?.(instance);
      // (#3049 C1) Deferred top-level init (host lane): run the
      // exported __module_init now that setInstance has wired the
      // runtime. Same try as instantiate + test(), so a top-level
      // throw keeps its pre-defer classification.
      const moduleInit = (instance.exports as any).__module_init;
      if (typeof moduleInit === "function") {
        moduleInit();
      }
      reachedFixtureTest = true;

      // Literal-harness completion is itself the positive verdict;
      // there is intentionally no synthetic `test` export.
      if (isNegative) {
        throw new Error(`expected ${negative!.phase} ${negative!.type} but compilation succeeded`);
      }
      if (isRuntimeNegative) throw originalHarnessNoThrow;
      if (isAsync) {
        // (#3496, #7532) Multi-module fixture tests execute in this
        // process instead of the unified worker, with its drive
        // (scripts/test262-native-drain.mjs): the host-free
        // compiler writes console output to its native sink, not
        // `consoleProxy`, so drain the Wasm queue and copy that
        // sink into the same marker buffer before polling.
        // (#6685) Feature-detected from the exports, never by target
        // name — the native regime in a JS environment has the
        // microtask ring but prints through the console capability.
        const drainError = drainAndCaptureNativeStdout(
          instance.exports,
          linkedPeerExports(target, result, importObj),
          appendFixtureOutput,
        );
        const marker = (prefix: string) => fixtureOutput.find((line) => line.includes(prefix));
        const deadline = Date.now() + 1_000;
        while (Date.now() < deadline && !marker("Test262:AsyncTestComplete") && !marker("Test262:AsyncTestFailure")) {
          await new Promise((resolveTurn) => setTimeout(resolveTurn, 10));
        }
        const failure = marker("Test262:AsyncTestFailure");
        if (failure) throw new Error(failure);
        if (!marker("Test262:AsyncTestComplete")) {
          const detail =
            drainError != null
              ? `async continuation threw before completion: ${extractWasmExceptionMessage(drainError, instance)}`
              : "async completion marker not observed";
          throw new Error(detail);
        }
      }
      record("pass", undefined, reachedRecordMetadata);
      return;
    } catch (execErr: any) {
      // #3407: recordResult() writes the canonical JSONL row and then
      // throws a ConformanceError sentinel for any non-pass verdict.
      // The "pass" record above can be reclassified to compile_error
      // inside recordResult (standalone host-import leak) and throw
      // that sentinel INTO this catch. Reclassifying it here would
      // write a SECOND, contradictory row for the same file. Rethrow
      // the already-recorded verdict before any classification branch;
      // the outer guard is defense in depth.
      if (isRecordedVerdictSentinel(execErr)) throw execErr;
      const execRecordMetadata = metadataFromImports(result.imports, reachedFixtureTest);
      if (execErr === originalHarnessNoThrow) {
        record("fail", `expected runtime ${negative!.type} but execution succeeded`, execRecordMetadata);
      } else if (
        isRuntimeNegative &&
        runtimeNegativeThrowAccepted(execErr, readThrownValue(execErr, { instance: fixtureInstance }), {
          expectedErrorType: negative!.type,
          prepared: REQUIRED_PREPARED,
        })
      ) {
        // A throw from the start function IS the expected runtime
        // error for a runtime-negative test.
        record("pass", undefined, execRecordMetadata);
      } else if (isNegative) {
        // (#2920) STRICT compile-SUCCEEDED arm (fixture path). The
        // compiler emitted no diagnostic, so the expected
        // parse/early error was NOT detected at compile time. An
        // incidental Wasm validation / start-function throw is not
        // spec-conformant detection => fail (was scored `pass`).
        // Intentional verdict tightening (plan/issues/2920).
        const { status, error } = negativeCompileSucceededVerdict(negative!.type, negative!.phase);
        record(status, error, execRecordMetadata);
      } else {
        record("fail", String(execErr), execRecordMetadata);
      }
    }
  } catch (e: any) {
    // #1221/#3407: recordResult() throws a ConformanceError after
    // writing the JSONL row whenever status !== "pass". If we
    // catch THAT and call recordResult again, we double-write
    // the row (e.g. a "fail" row followed by a "compile_error"
    // row prefixed "[fail] …"). Re-throw so the inner record
    // is the only JSONL entry, matching the non-FIXTURE path
    // which has no outer catch. Shared guard with the inner catch
    // so both catches apply one identical duplicate policy.
    if (isRecordedVerdictSentinel(e)) throw e;
    record("compile_error", e.message ?? String(e), {
      reachedTest: false,
    });
  }
}

/** Compile and run one test for one lane, and record its row. Throws for every verdict but a pass. */
async function runTest262File({
  test: { category, filePath, relPath },
  lane,
  exactManifestFile,
  includeProposals,
  excluded,
  programs,
}: FileRun): Promise<void> {
  const recordResult = lane.recorder.record;
  // #1521 — Path-scoped filter. Applied BEFORE source read / parse /
  // cache lookup so narrowly-scoped PRs skip ~40k tests entirely
  // (no compile, no record, no execution). Empty / unset filter
  // (the default) is a no-op. See `matchesPathFilter` in
  // test262-runner.ts for the matching semantics.
  if (!exactManifestFile && !matchesPathFilter(relPath)) return;

  const source = readFileSync(filePath, "utf-8");
  const meta = parseMeta(source);
  let compilerAttempts = 0;
  // Of a sampled file only: false once one of its compiles was too slow for the checks.
  let preparedSelfChecks: boolean | undefined;
  const runWorkerTest = async (
    jobSource: string,
    opts: WorkerOptions,
    timeoutMs: number,
    shared?: SharedPrograms,
  ): Promise<TestResult> => {
    const run = (preparedSelfChecks: boolean, limitMs: number) => {
      const job = { ...opts, preparedSelfChecks };
      return shared
        ? shared.run(lane, jobSource, job, limitMs)
        : pool!.runTest(
            jobSource,
            { ...job, target: lane.target === "gc" ? undefined : lane.target, asNative: lane.asNative },
            limitMs,
          );
    };
    const result = REQUIRED_PREPARED
      ? await runWithPreparedSelfCheckSample(relPath, timeoutMs, run)
      : await run(false, timeoutMs);
    compilerAttempts += Number(test262CompilerResultMetadata(result).compilerAttempts ?? 0);
    if (result.preparedSelfChecks !== undefined)
      preparedSelfChecks = result.preparedSelfChecks && preparedSelfChecks !== false;
    return result;
  };
  // Retain the primary variant through strict poison/timeout retries.
  // A retried strict result alone cannot certify both executions.
  let primaryVariantIdentity: RecordMetadata | undefined;
  const metadataFromWorkerResult = (result: TestResult, reached = false): RecordMetadata => {
    const current = baseWorkerMetadata(result, reached);
    return {
      ...current,
      compilerAttempts,
      preparedSelfChecks,
      ...(primaryVariantIdentity
        ? {
            compilerPathVerified:
              primaryVariantIdentity.compilerPathVerified === true && current.compilerPathVerified === true,
            frontendPathVerified:
              primaryVariantIdentity.frontendPathVerified === true && current.frontendPathVerified === true,
          }
        : {}),
    };
  };
  // Exact discovery intentionally realpaths each file to enforce
  // containment. Keep its canonical manifest identity for policy
  // rules, since a symlinked corpus root may erase `test262/` from
  // the physical pathname. Legacy discovery keeps its raw path.
  const policyRelPath = exactManifestFile ? relPath : undefined;
  const scopeInfo = classifyTestScope(source, meta, filePath, policyRelPath);

  // Don't record non-official tests in the official-only scope;
  // retain the scope-specific identity so the manifest proves why
  // the callback has no JSONL verdict.
  if (!includeProposals && !scopeInfo.official) {
    excluded(scopeInfo.scope);
    return;
  }

  if (!meta.negative) {
    const filter = shouldSkip(source, meta, filePath, policyRelPath);
    if (filter.skip) {
      recordResult(relPath, category, "skip", filter.reason, undefined, scopeInfo);
      return;
    }
  }

  // (#3370) The verdict-bearing runner compiles the literal upstream
  // harness assembly. wrapTest() remains available for targeted
  // compiler diagnostics, but its source rewrites are not a
  // conformance oracle: they can delete checks or turn top-level
  // globals into function locals.
  const harnessAssembly = assembleOriginalHarness(source, meta, { hasIterator: REQUIRED_PREPARED });
  // (#3461) Fast native-harness oracle (host lane). When active, the
  // worker path below compiles ONLY `bindingShim + body` and runs the
  // harness prefix natively. The in-process FIXTURE path (rare, ~172
  // multi-module tests) keeps the honest whole-assembly compile — it
  // has no native runInContext step — so those rows stay honest even
  // in a fast run. When the flag is off, `nativeAssembly` is null and
  // nothing below diverges from the honest path (AC#2).
  const nativeAssembly = !REQUIRED_PREPARED && NATIVE_HARNESS_ORACLE ? assembleNativeHarness(source, meta) : null;
  // (#3451 slice 3) Linked-harness shadow oracle. The split is the
  // slice-1 one — strict-neutral prefix + body-only unit — so the
  // primary and strict-rerun variants reuse ONE provider artifact.
  // `raw` tests carry no harness and bypass the provider entirely,
  // exactly as the artifact model requires. The in-process FIXTURE
  // path keeps the honest compile (it has no provider seam), so those
  // rows stay honest even in a linked run.
  const linkedAssembly = !REQUIRED_PREPARED && LINKED_HARNESS_ORACLE ? assembleLinkedHarness(source, meta) : null;
  // The prefix is strict-neutral, so ONE descriptor serves the primary
  // and the strict rerun; only `linkedHarnessBody`/`linkedHarnessStrict`
  // are re-set per variant, at the run site.
  const linkedHarnessOpts: {
    linkedHarness?: boolean;
    linkedHarnessPrefix?: string;
    linkedHarnessBody?: string;
    linkedHarnessStrict?: boolean;
    linkedHarnessHonestSource?: string;
  } =
    linkedAssembly && !linkedAssembly.raw
      ? {
          linkedHarness: true,
          linkedHarnessPrefix: linkedAssembly.harnessPrefix,
          linkedHarnessBody: linkedAssembly.primary.body,
          linkedHarnessStrict: linkedAssembly.primary.strict,
          // (#6723 D3) The per-row fallback compiles THIS — the
          // honest assembly of the same variant — not
          // `prefix + bodySource`, which puts a strict variant's
          // directive after the harness (no longer a prologue) and
          // skips the honest-only strata (#4626 `$262` rename).
          linkedHarnessHonestSource: harnessAssembly.primary.source,
        }
      : {};
  const inferModuleStrictArguments = isModuleGoal(category, meta, source);
  // (#6491 r3) Explicit SCRIPT goal, from METADATA only — see
  // `isScriptGoal`. Passed to BOTH lanes' compile options below so the
  // honest whole-assembly and the linked body-only unit see the same
  // goal; the three Script-goal early-error rules fire on it alone.
  const scriptGoal = isScriptGoal(category, meta);
  const isNegative =
    meta.negative &&
    (meta.negative.phase === "parse" || meta.negative.phase === "early" || meta.negative.phase === "resolution");
  const isRuntimeNegative = meta.negative?.phase === "runtime";
  let compileSource = harnessAssembly.primary.source;
  let lineAdjustOffset = harnessAssembly.primary.bodyLineOffset;

  // Multi-file compilation for FIXTURE imports (handled in-process)
  const testRelativePath = test262FixtureRelativePath(filePath, relPath, exactManifestFile);
  const fixtureGraph = resolveFixtureGraph(source, testRelativePath);
  // Test262's module-namespace cases intentionally self-import the
  // entry (`import * as ns from './<own-file>.js'`). The single-file
  // worker has no module record for that edge: preprocessing leaves
  // an unresolved namespace binding, which becomes `ns is not
  // defined`. Scope this route to the issue's namespace tree so
  // unrelated self-import rows retain their measured path. Preserve
  // the literal source and route only this graph shape through
  // compileMulti under its pinned virtual key. This is not a fixture
  // rewrite; ordinary relative imports and every non-self
  // single-source test retain their existing path.
  const isModuleNamespaceTest = relPath.startsWith("test/language/module-code/namespace/");
  const selfModuleImport = isModuleNamespaceTest && hasSelfModuleImport(testRelativePath, source);
  const preparedGraph = REQUIRED_PREPARED
    ? {
        wholeProgram: REQUIRED_REQUEST,
        fixtureFiles: fixtureGraph.fixtureFiles,
        dynamicFixtureFiles: fixtureGraph.dynamicFixtureFiles,
        entryFile: fixtureGraph.entryFile,
        requiresEntrySelfImportGraph: fixtureGraph.requiresEntrySelfImportGraph || selfModuleImport,
      }
    : {};
  // #3509/#3494 — Dynamic fixture metadata alone does not mean this
  // test executes import(). Standalone import() of a module outside
  // the compiled graph settles as a rejected Promise at runtime. Do
  // not turn dynamic fixtures into eager compileMulti inputs.
  if (
    !REQUIRED_PREPARED &&
    (Object.keys(fixtureGraph.fixtureFiles).length > 0 ||
      selfModuleImport ||
      fixtureGraph.requiresEntrySelfImportGraph === true)
  ) {
    return runFixtureGraphInProcess({
      source: compileSource,
      fixtureGraph,
      target: lane.target,
      goal: { inferModuleStrictArguments, scriptGoal },
      negative: meta.negative,
      isAsync: harnessAssembly.async,
      record: (status, error, metadata) =>
        recordResult(relPath, category, status, error, undefined, scopeInfo, undefined, metadata),
    });
  }

  // ── Normal path: unified compile+execute in fork ────────
  // Cache disabled — stale cache entries caused false baselines.
  // Every test is compiled and executed fresh each run.
  const wasmPath = REQUIRED_PREPARED ? undefined : "";
  const metaPath = REQUIRED_PREPARED ? undefined : "";
  // (#3461) In fast native-harness mode the worker compiles ONLY
  // `bindingShim + body` and runs `harnessPrefix` natively. The prefix
  // is strict-neutral (identical for the primary and strict-rerun
  // variants), so a single `nativeHarnessOpts` object carries it to all
  // run sites, including the poison/timeout retries. When the flag is
  // off, `nativeAssembly` is null → `nativeHarnessOpts` is empty and the
  // opts objects are byte-identical to the honest path (AC#2).
  const nativeHarnessOpts: { nativeHarness?: boolean; harnessPrefix?: string } = nativeAssembly
    ? { nativeHarness: true, harnessPrefix: nativeAssembly.primary.harnessPrefix }
    : {};
  // (#5353) Link the compiled `Temporal` global (#4628) for rows that
  // need it. The gate is shared with tests/test262-runner.ts
  // (scripts/test262-temporal.mjs) so the two lanes can never disagree
  // about which rows get a binding — a disagreement shows up as
  // phantom baseline drift in the validator, not as a visible bug.
  //
  // (#5383 S3) WHICH LANE may link is now a shared answer too —
  // `TEMPORAL_LANE_ENABLED`, hoisted to module scope because it reads
  // the pre-warm stamp from disk and the answer cannot change inside a
  // run. Host is unconditionally eligible (unchanged); standalone only
  // when a standalone-keyed artifact was pre-warmed, so a missing one
  // leaves every row unlinked exactly as before. `false` ⇒ the message
  // is byte-identical to the pre-#5353 one.
  const needsTemporal = TEMPORAL_LANE_ENABLED && test262NeedsTemporalGlobal(relPath, meta.features);
  if (nativeAssembly) {
    compileSource = nativeAssembly.primary.bindingShim + nativeAssembly.primary.body;
    lineAdjustOffset = nativeAssembly.primary.bodyLineOffset;
  } else if (linkedAssembly && !linkedAssembly.raw) {
    // Body-only unit. The worker prepends the getter prelude (whose
    // length it alone knows) and can reconstruct the honest assembly
    // from `linkedHarnessPrefix` for the per-row fallback.
    compileSource = linkedAssembly.primary.bodySource;
    lineAdjustOffset = linkedAssembly.primary.bodyLineOffset;
  }
  const workerOptions = (label: string): WorkerOptions => ({
    isNegative: isNegative || false,
    isRuntimeNegative: isRuntimeNegative || false,
    expectedErrorType: meta.negative?.type,
    negativePhase: meta.negative?.phase,
    originalHarness: true,
    asyncTest: harnessAssembly.async,
    wasmPath,
    metaPath,
    label,
    ...preparedGraph,
    inferModuleStrictArguments,
    scriptGoal,
    temporal: needsTemporal,
    ...nativeHarnessOpts,
    // (#6723 D2) `compileSource` is the linked BODY-ONLY unit in a linked run; a retry without the descriptor
    // compiled the body with no harness at all, so every retried row scored `verifyProperty is not defined`.
    ...linkedHarnessOpts,
  });
  const runHarnessSource = (variantSource: string, label: string) =>
    runWorkerTest(variantSource, workerOptions(label), COMPILE_TIMEOUT_MS, programs);
  /** Run `compileSource` once more, alone, and record that verdict. */
  const recordRetry = async (kind: string): Promise<void> => {
    const retry = await runRetrySerial(() =>
      runWorkerTest(compileSource, workerOptions(`${relPath} [${kind}]`), retryTimeoutMs(lane)),
    );
    const error = retry.error ? adjustErrorLines(retry.error, lineAdjustOffset) : undefined;
    const executed = retry.status === "pass" || retry.status === "fail";
    recordResult(
      relPath,
      category,
      retry.status,
      retry.status === "pass" ? undefined : (error ?? (executed ? "fail after retry" : retry.status)),
      { compileMs: retry.compileMs, execMs: retry.execMs },
      scopeInfo,
      { retried: true, retryCount: 1 },
      metadataFromWorkerResult(retry, executed),
    );
  };

  let r = await runHarnessSource(compileSource, relPath);
  // (#6723 D3) A linked row that fell back compiled the HONEST
  // assembly, so its error lines are offset by the honest prefix.
  if ((r as { linkedFallback?: boolean }).linkedFallback) {
    lineAdjustOffset = harnessAssembly.primary.bodyLineOffset;
  }
  if (r.status === "pass" && harnessAssembly.strictRerun) {
    const primaryCompileMs = r.compileMs ?? 0;
    const primaryExecMs = r.execMs ?? 0;
    // (#3451) The strict rerun links the SAME provider artifact with
    // the strict prelude — strictness belongs to the body unit, not
    // to the harness object, so no second provider is built.
    compileSource = nativeAssembly?.strictRerun
      ? nativeAssembly.strictRerun.bindingShim + nativeAssembly.strictRerun.body
      : linkedAssembly?.strictRerun && !linkedAssembly.raw
        ? linkedAssembly.strictRerun.bodySource
        : harnessAssembly.strictRerun.source;
    lineAdjustOffset = nativeAssembly?.strictRerun
      ? nativeAssembly.strictRerun.bodyLineOffset
      : linkedAssembly?.strictRerun && !linkedAssembly.raw
        ? linkedAssembly.strictRerun.bodyLineOffset
        : harnessAssembly.strictRerun.bodyLineOffset;
    if (linkedAssembly?.strictRerun && !linkedAssembly.raw) {
      linkedHarnessOpts.linkedHarnessBody = linkedAssembly.strictRerun.body;
      linkedHarnessOpts.linkedHarnessStrict = linkedAssembly.strictRerun.strict;
      linkedHarnessOpts.linkedHarnessHonestSource = harnessAssembly.strictRerun.source;
    }
    const primaryIdentity = baseWorkerMetadata(r);
    primaryVariantIdentity = primaryIdentity;
    const strictResult = await runHarnessSource(compileSource, `${relPath} [strict rerun]`);
    if ((strictResult as { linkedFallback?: boolean }).linkedFallback) {
      lineAdjustOffset = harnessAssembly.strictRerun.bodyLineOffset;
    }
    r = {
      ...strictResult,
      ...(strictResult.status === "pass"
        ? {}
        : { error: `strict rerun: ${strictResult.error ?? strictResult.status}` }),
      compileMs: primaryCompileMs + (strictResult.compileMs ?? 0),
      execMs: primaryExecMs + (strictResult.execMs ?? 0),
    };
    const strictIdentity = baseWorkerMetadata(strictResult);
    combinedWorkerMetadata.set(r, {
      ...strictIdentity,
      compilerPathVerified:
        primaryIdentity.compilerPathVerified === true && strictIdentity.compilerPathVerified === true,
      frontendPathVerified:
        primaryIdentity.frontendPathVerified === true && strictIdentity.frontendPathVerified === true,
    });
  }

  const timing = { compileMs: r.compileMs, execMs: r.execMs };

  // Map worker result to recordResult
  if (r.status === "pass") {
    recordResult(relPath, category, "pass", undefined, timing, scopeInfo, undefined, metadataFromWorkerResult(r, true));
    return;
  }

  if (
    r.status === "compile_error" ||
    r.status === "compile_timeout" ||
    (r.status === "fail" && isPoisonCompileError(r.error))
  ) {
    // #1862 — a poison-class compile_error from the unified worker
    // is a contaminated verdict. The worker requests a recycle
    // before the pool dispatches more work; retry this file once in
    // a clean fork and record only the clean retry result.
    // #1957 — the same poison signature can arrive with
    // status="fail" ("wasm exception during compile (poisoned
    // built-in)" is sent as fail, not compile_error), which used to
    // bypass this retry entirely. Both statuses are contaminated
    // verdicts; retry both.
    if ((r.status === "compile_error" || r.status === "fail") && isPoisonCompileError(r.error)) {
      lane.poisonRetriesUsed++;
      return recordRetry("poison retry");
    }

    // #1589 — auto-retry compile_timeout in isolation. Most CI
    // timeouts are fork-pool contention flakes that pass in <300 ms
    // when not competing with siblings. Retry once
    // (`retryTimeoutMs`), serialized via a per-shard mutex. Capped at
    // MAX_RETRIES_PER_SHARD so a broken pool doesn't blow up the
    // shard's wall time.
    if (r.status === "compile_timeout" && lane.retriesUsed < MAX_RETRIES_PER_SHARD) {
      lane.retriesUsed++;
      return recordRetry("retry");
    }

    const error = r.error ? adjustErrorLines(r.error, lineAdjustOffset) : r.status;
    recordResult(relPath, category, r.status, error, timing, scopeInfo, undefined, metadataFromWorkerResult(r, false));
    return;
  }

  if (r.status === "fail") {
    let error = r.error || "unknown failure";

    // Enrich error with source context
    if (r.isException) {
      const fnMatch = error.match(/\[in (\w+)\(\)\]/);
      if (fnMatch) {
        const fname = fnMatch[1];
        if (fname !== "test") {
          const lines = source.split("\n");
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes(`function ${fname}`) || lines[i].includes(`${fname}(`)) {
              const ctx = lines[i].trim().substring(0, 80);
              error = error.replace(`[in ${fname}()]`, `[in ${fname}() at L${i + 1}: ${ctx}]`);
              break;
            }
          }
        }
      }
      const desc = meta.description?.substring(0, 100) ?? "";
      if (/TypeError \(null\/undefined/.test(error) && desc) {
        error = `${error}: ${desc}`;
      }
    }

    if (r.runtimeNegativeNoThrow) {
      error = `expected runtime ${meta.negative!.type} but succeeded`;
    }

    if (r.ret !== undefined && r.ret !== 1 && !r.isException && !r.runtimeNegativeNoThrow) {
      if (r.ret === -262 || (r as { vacuous?: boolean }).vacuous) {
        // (#2939/#2940) keep the vacuity message (not "returned -262").
        error = "vacuous: harness-wrapper callback never executed (#2940) — no assertion ran";
      } else if (r.ret === -1) {
        const desc = meta.description?.substring(0, 100) ?? "";
        const throwsMatch = source.match(/assert\.throws\s*\(\s*(\w+Error)/);
        const expectedErr = throwsMatch ? throwsMatch[1] : null;
        let context = desc || "exception in test body";
        if (expectedErr) context = `expected ${expectedErr} — ${context}`;
        error = `returned -1 — ${context}`;
      } else {
        error = `returned ${r.ret} — ${findNthAssert(source, r.ret)}`;
      }
    }

    recordResult(relPath, category, "fail", error, timing, scopeInfo, undefined, metadataFromWorkerResult(r, true));
    return;
  }

  // Fallback
  recordResult(
    relPath,
    category,
    r.status || "fail",
    r.error || "unknown",
    timing,
    scopeInfo,
    undefined,
    metadataFromWorkerResult(r, false),
  );
}

/**
 * Register vitest describe/it blocks for this chunk's share of tests.
 *
 * Each it() sends source to a unified fork pool that compiles + executes
 * the test in one process. No separate Phase 1 needed.
 */
export function runTest262Chunk(chunkIndex: number, totalChunks: number) {
  // Build the exact selected test list. Proposal callbacks remain registered
  // when the official-only scope is active so their early return is explicit in
  // the shard manifest instead of being indistinguishable from a lost callback.
  const includeProposals = process.env.TEST262_INCLUDE_PROPOSALS === "1";
  const exactManifestFile = getTest262ExactManifestFile();
  const allTests: Test262ChunkTest[] = [];
  for (const { category, filePath, relPath } of discoverTest262TestFiles({ exactManifestFile })) {
    // Discover all candidates; official-scope exclusion is recorded by the
    // callback after metadata classification below.
    allTests.push({
      category,
      durationMs: durationOf(relPath),
      filePath,
      ordinal: allTests.length,
      relPath,
    });
  }

  const chunk = assignBalancedChunk(allTests, chunkIndex, totalChunks);
  const myTests = chunk.tests;

  // These counters belong to this shard invocation. Vitest can load several
  // local shard entry files in one parent process, so completion evidence must
  // not infer one shard's settlement from another shard's counters.
  const registeredPaths = myTests.map((test) => test.relPath);
  const runs = LANES.map((lane) => ({
    lane,
    exclusions: { proposal: [] as string[], official: [] as string[] },
    callbacksStarted: 0,
    callbacksSettled: 0,
    shardCompletionPath: getTest262ShardCompletionPath(lane.recorder.path, chunkIndex, totalChunks),
  }));
  /** Every lane runs to its end, whatever the verdicts of the others are. */
  const runOnLanes = async (test: Test262ChunkTest) => {
    const programs = BESIDE_LINEAR ? new SharedPrograms() : undefined;
    const verdicts = await Promise.allSettled(
      runs.map(async (run) => {
        run.callbacksStarted++;
        try {
          const excluded = (scope: Test262Scope) =>
            run.exclusions[scope === "proposal" ? "proposal" : "official"].push(test.relPath);
          await runTest262File({ test, lane: run.lane, exactManifestFile, includeProposals, excluded, programs });
        } finally {
          run.callbacksSettled++;
        }
      }),
    );
    const failure = verdicts.find((verdict) => verdict.status === "rejected");
    if (failure) throw failure.reason;
  };
  // Sort within the shard by descending known duration (slow tests first).
  // Tests absent from `slowTestDurationMs` keep their natural order behind the
  // timed ones (Array.prototype.sort is stable on Node ≥ 12).
  // Effect: a shard's worst-case wall time is dominated by max(timed test)
  // rather than max + sum-of-tail. See tests/test262-slow-tests.json for the
  // source of truth and how to refresh.
  myTests.sort((a, b) => b.durationMs - a.durationMs || a.ordinal - b.ordinal);

  const byCategory = new Map<string, Test262ChunkTest[]>();
  for (const test of myTests) {
    const { category } = test;
    let arr = byCategory.get(category);
    if (!arr) {
      arr = [];
      byCategory.set(category, arr);
    }
    arr.push(test);
  }

  beforeAll(() => {
    pool = new CompilerPool(POOL_SIZE, "unified");
    console.log(
      `Chunk ${chunkIndex + 1}/${totalChunks}: ${myTests.length} tests, est ${Math.round(chunk.weightMs / 1000)}s, ${POOL_SIZE} unified fork workers`,
    );
  }, 30_000);

  afterAll(() => {
    // Snapshot this before pool shutdown: a shutdown can make queued work
    // disappear without ever entering its callback, and that must remain an
    // incomplete shard rather than looking settled after teardown.
    const callbacks = runs.map(({ callbacksStarted, callbacksSettled }) => ({
      callbacksStarted,
      callbacksSettled,
      allCallbacksSettled: callbacksStarted === registeredPaths.length && callbacksSettled === registeredPaths.length,
    }));
    return (async () => {
      let shutdownFailed = false;
      let shutdownError: unknown;
      let closeFailed = false;
      let closeError: unknown;
      try {
        await pool?.shutdown();
      } catch (error) {
        shutdownFailed = true;
        shutdownError = error;
      } finally {
        pool = null;
        try {
          for (const { lane } of runs) lane.recorder.close();
        } catch (error) {
          closeFailed = true;
          closeError = error;
        }
      }
      if (shutdownFailed && closeFailed) {
        throw new AggregateError([shutdownError, closeError], "Compiler pool shutdown and Test262 JSONL close failed");
      }
      if (shutdownFailed) throw shutdownError;
      if (closeFailed) throw closeError;

      for (const [index, { lane, exclusions, shardCompletionPath }] of runs.entries()) {
        const { recorder, retriesUsed, poisonRetriesUsed } = lane;
        const target = lane.asNative ? "native" : (lane.target ?? "gc");
        recorder.logSummary(`${chunkIndex + 1}/${totalChunks} (${target})`);
        if (retriesUsed > 0)
          console.log(`Compile-timeout retries (#1589): ${retriesUsed}/${MAX_RETRIES_PER_SHARD} used`);
        if (poisonRetriesUsed > 0) console.log(`Poison-error retries (#1862): ${poisonRetriesUsed} used`);

        const canonicalVerdicts = recorder.rowCount(registeredPaths);
        const completion = {
          schema: "test262-shard-completion-v2",
          runTimestamp: RUN_TIMESTAMP,
          chunkIndex,
          chunkTotal: totalChunks,
          target,
          registeredTests: registeredPaths.length,
          registeredPaths,
          // Keep recordedRows for the existing artifact readers while naming the
          // invariant explicitly for new validators.
          recordedRows: canonicalVerdicts,
          canonicalVerdicts,
          exclusions: {
            proposal: { count: exclusions.proposal.length, paths: [...exclusions.proposal].sort() },
            official: { count: exclusions.official.length, paths: [...exclusions.official].sort() },
          },
          ...callbacks[index]!,
        };
        try {
          // A duplicate RUN_TIMESTAMP must never replace evidence from an earlier
          // attempt. The shell runner supplies a fresh timestamp; a collision is
          // an infrastructure error that should remain visible to the validator.
          writeFileSync(shardCompletionPath, JSON.stringify(completion, null, 2) + "\n", { flag: "wx" });
        } catch (error) {
          console.error(`Test262 shard completion manifest was not created: ${shardCompletionPath}: ${String(error)}`);
          throw error;
        }
      }
    })();
  }, 10_000);

  for (const [category, tests] of byCategory) {
    // describe.concurrent lets vitest run it() blocks within this describe up
    // to `maxConcurrency` at a time (set in vitest.config.ts). Without it,
    // vitest runs tests sequentially within a describe, starving the
    // CompilerPool of work and stretching runs from ~15 min to 150+ min.
    describe.concurrent(`test262: ${category}`, () => {
      for (const test of tests) {
        // A sampled file may compile twice, once with the slow checks, and its strict rerun again (#8657).
        const compiles = LANES.length * (REQUIRED_PREPARED && runsPreparedSelfChecks(test.relPath) ? 3 : 1);
        it(test.relPath, () => runOnLanes(test), compiles * IT_TIMEOUT_MS);
      }
    });
  }
}
