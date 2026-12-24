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
import {
  requireTest262CompilerPath,
  test262CacheDirectoryName,
  test262RequestedCompilerPathMetadata,
} from "../scripts/test262-compiler-path.mjs";
import { createHash } from "crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  writeSync as fdWrite,
  fsyncSync,
  openSync,
} from "fs";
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
import { normalizeErrorSignature } from "./test262-error-signature.js";
import { ORACLE_FAST_REV, ORACLE_VERSION } from "./test262-oracle-version.js";
import {
  classifyError,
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
// result, we re-run the test serially with a tighter ceiling. If it
// passes, we record `pass` with `retried: true`. If it still times out or
// fails, we record the (new) failure. A per-shard counter caps retries at
// MAX_RETRIES_PER_SHARD so a systemically broken pool doesn't add
// MAX_RETRIES * RETRY_TIMEOUT_MS of wall time.
const MAX_RETRIES_PER_SHARD = 10;
// #8908 — the IR path compiles the Temporal library into every program that
// names Temporal: 43 s at most beside three other workers, 22 s alone.
const RETRY_TIMEOUT_MS = REQUIRED_PREPARED ? 40_000 : 10_000;
// #7537 — the per-compile ceiling. The single-worker re-check of a watched
// compile_timeout sets its own (scripts/test262-recheck.sh).
const COMPILE_TIMEOUT_MS = Number(process.env.TEST262_COMPILE_TIMEOUT_MS) || (REQUIRED_PREPARED ? 120_000 : 30_000);
let retriesUsed = 0;
let poisonRetriesUsed = 0;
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

// ── Result tracking (JSONL output for report.html) ──────────────────

const RESULTS_DIR = join(import.meta.dirname ?? ".", "..", "benchmarks", "results");
mkdirSync(RESULTS_DIR, { recursive: true });

// Timestamped filename — env var from run-test262-vitest.sh, or generate one
const RUN_TIMESTAMP =
  process.env.RUN_TIMESTAMP || new Date().toISOString().replace(/[-:T]/g, "").replace(/\..+/, "").slice(0, 15);
const RESULT_PREFIX =
  process.env.TEST262_RESULT_PREFIX || test262ResultPrefix(TEST262_TARGET ?? "gc", TEST262_COMPILER_PATH);
const JSONL_PATH = join(RESULTS_DIR, `${RESULT_PREFIX}-results-${RUN_TIMESTAMP}.jsonl`);

// Open results JSONL — each chunk appends independently
const jsonlFd = openSync(JSONL_PATH, "a");
let flushCount = 0;

const summary = {
  total: 0,
  pass: 0,
  fail: 0,
  compile_error: 0,
  compile_timeout: 0,
  skip: 0,
};
// Keep a per-identity count in addition to the headline counters. The latter
// are useful for logging, but a Vitest parent may host several local shard
// entry files; filtering this map by one shard's registered paths makes that
// shard's manifest independent of another shard's summary state.
const canonicalRowCounts = new Map<string, number>();
type StatusCounts = {
  pass: number;
  fail: number;
  compile_error: number;
  compile_timeout: number;
  skip: number;
  total: number;
};

function createEmptyCounts(): StatusCounts {
  return {
    pass: 0,
    fail: 0,
    compile_error: 0,
    compile_timeout: 0,
    skip: 0,
    total: 0,
  };
}

const catCounts: Record<string, StatusCounts> = {};

const errorCategoryCounts: Record<string, number> = {};
const skipReasonCounts: Record<string, number> = {};

class ConformanceError extends Error {
  constructor(status: string, detail?: string) {
    super(`[${status}] ${detail || "unknown"}`);
    this.name = "ConformanceError";
  }
}

type RecordMetadata = {
  compilerAttempts?: number;
  compilerPathVerified?: boolean;
  executionCompilerPath?: string;
  preparedExecutionReport?: Readonly<Record<string, unknown>>;
  frontendPathVerified?: boolean;
  preparedFrontendReport?: Readonly<Record<string, unknown>>;
  compilerPathFailureKind?: string;
  imports?: string[];
  hostImportLeakClass?: string;
  // Fallback-free pass metric (worker `summarizeIrRoute`).
  irUnits?: number;
  irLegacyUnits?: number;
  irDualUnits?: number;
  irFallbackCodes?: readonly { code: string; count: number }[];
  reachedTest?: boolean;
  // (#7354 U) Prepared lane: the functions whose body is the run-time abort (`src/ir/control-flow/abort-bodies.ts`).
  abortBodies?: readonly { readonly name: string; readonly line: number; readonly detail: string }[];
  // (#2939/#2940) True when the `fail` is a vacuity correction (harness-wrapper
  // callback never executed). Surfaced in the JSONL so the report tallies the
  // integrity correction separately from genuine fails.
  vacuous?: boolean;
  // (#3451) Set by the worker when the LINKED shadow lane could not compile
  // this body against the harness provider and fell back to the honest whole
  // assembly for this row. Per-row, never per-run: a lane that silently
  // degraded on some rows would report an unearned parity number.
  linkedFallback?: boolean;
  // (#8657) A sampled file only: whether the Prepared self-checks ran on it.
  preparedSelfChecks?: boolean;
  // (#6486) Why this row fell back, carried into the JSONL so the non-authoritative
  // parity report can histogram the misses. Linked lane only; absent everywhere else.
  linkedFallbackReason?: string;
};

function summarizeImportName(desc: any): string | undefined {
  if (!desc || typeof desc !== "object") return undefined;
  const moduleName = desc.module ?? desc.moduleName ?? desc.module_name ?? "env";
  const name = desc.name ?? desc.field ?? desc.fieldName ?? desc.importName;
  return name ? `${moduleName}::${name}` : undefined;
}

function summarizeImports(imports: any[] | undefined): string[] {
  if (!Array.isArray(imports)) return [];
  return [...new Set(imports.map(summarizeImportName).filter((name): name is string => Boolean(name)))].sort();
}

function classifyHostImportLeak(imports: string[] | undefined): string | undefined {
  if (!imports || imports.length === 0) return undefined;
  const joined = imports.join(" ");
  if (
    /__extern_|__object_|__defineProperty|__get_builtin|__new_plain_object|__register_|__proto_method_call/.test(joined)
  ) {
    return "dynamic_object_property";
  }
  if (/__iterator|__array_from_iter|__gen_|generator|async_iterator/.test(joined)) return "iterator_protocol";
  if (/RegExp_|regexp/i.test(joined)) return "regexp";
  if (/JSON_/i.test(joined)) return "json";
  if (/__extern_eval|__dynamic_import|Function_new/.test(joined)) return "dynamic_code";
  if (/wasm:js-string/.test(joined)) return "js_string";
  if (/wasi_snapshot_preview1/.test(joined)) return "wasi";
  return "host_import";
}

function metadataFromImports(imports: any[] | undefined, reachedTest: boolean): RecordMetadata {
  const names = summarizeImports(imports);
  return {
    ...(names.length > 0 ? { imports: names } : {}),
    ...(names.length > 0 ? { hostImportLeakClass: classifyHostImportLeak(names) } : {}),
    reachedTest,
  };
}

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

function recordResult(
  file: string,
  category: string,
  status: string,
  error?: string,
  timing?: { compileMs?: number; execMs?: number },
  scopeInfo?: { scope: Test262Scope; official: boolean; reason?: string; strict?: "only" | "no" | "both" },
  retryInfo?: { retried?: boolean; retryCount?: number },
  metadata?: RecordMetadata,
) {
  const hostImportError = status === "pass" ? standaloneHostImportError(TEST262_TARGET, metadata?.imports) : undefined;
  if (hostImportError) {
    status = "compile_error";
    error = hostImportError;
  }
  const errorCategory = status === "fail" || status === "compile_error" ? classifyError(error) : undefined;

  const entry = JSON.stringify({
    timestamp: new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" }),
    // #2096: oracle identity. Every row carries the version of the verdict
    // logic that produced its status so diff-test262 can refuse cross-version
    // comparisons (which would read oracle skew as regressions). Bump in
    // tests/test262-oracle-version.ts when the oracle tightens (e.g. #1945).
    oracle_version: ORACLE_VERSION,
    ...test262RequestedCompilerPathMetadata(TEST262_COMPILER_PATH, TEST262_TARGET),
    ...(REQUIRED_PREPARED
      ? {
          compilerAttempts: metadata?.compilerAttempts ?? 0,
          compilerPathVerified: metadata?.compilerPathVerified === true,
          executionCompilerPath: metadata?.compilerPathVerified === true ? "ir" : "unknown",
          preparedExecutionReport: metadata?.preparedExecutionReport,
          frontendPathVerified: metadata?.frontendPathVerified === true,
          preparedFrontendReport: metadata?.preparedFrontendReport,
          compilerPathFailureKind: metadata?.compilerPathFailureKind,
        }
      : { compilerAttempts: metadata?.compilerAttempts ?? 0 }),
    // #3462: oracle LANE discriminator (the #3450 hybrid). "honest" is the
    // in-wasm v8 lane (host + standalone, the published number); a fast-mode
    // HOST run stamps "fast-nativeharness" and its own `oracle_fast_rev`. This
    // is an INDEPENDENT axis from oracle_version — a fast row and an honest row
    // are both v8 but produced by different oracles, so diff-test262 keys on the
    // (version, lane, fast_rev) tuple. Absent on pre-#3462 rows ⇒ treated as
    // "honest" (backward-compatible; existing honest baselines are unaffected).
    // (#3451) A linked row that fell back to the honest assembly for THIS body
    // (a link-shape compile error) is not a linked measurement and must not be
    // counted as one — it is stamped separately rather than silently.
    oracle_lane:
      ORACLE_LANE === "linked-harness" && metadata?.linkedFallback === true ? "linked-harness-fallback" : ORACLE_LANE,
    // (#6979) Row-format constant: the regime is the only policy since S7, but
    // baseline-pair admission and report merging still key on this field.
    semantic_providers: "auto",
    oracle_fast_rev: ORACLE_LANE === "fast-nativeharness" ? ORACLE_FAST_REV : undefined,
    file,
    category,
    status,
    error: error || undefined,
    error_category: errorCategory,
    error_signature: normalizeErrorSignature(status, errorCategory, error),
    imports: metadata?.imports && metadata.imports.length > 0 ? metadata.imports : undefined,
    host_import_leak_class: metadata?.hostImportLeakClass,
    // Fallback-free pass metric: terminal IR units and how many of them fell
    // back to a direct (legacy) body, with the fallback codes. Absent when the
    // compiler bundle recorded no outcome ledger.
    ir_units: metadata?.irUnits,
    ir_legacy_units: metadata?.irLegacyUnits,
    ir_dual_units: metadata?.irDualUnits,
    ir_fallback_codes: metadata?.irFallbackCodes,
    reached_test: metadata?.reachedTest ?? false,
    // (#8657) A sampled file only: whether the Prepared self-checks ran on it.
    prepared_self_checks: metadata?.preparedSelfChecks,
    // (#7354 U) The functions whose body is the run-time abort, with their refusal (Prepared lane only).
    abort_bodies: metadata?.abortBodies?.map((row) => `${row.name} (L${row.line}): ${row.detail}`),
    // (#2939/#2940) vacuity correction marker (only on `fail` rows it applies to).
    vacuous: metadata?.vacuous || undefined,
    // (#6486) Only ever present on a `linked-harness-fallback` row; truncated
    // because a compile-error message can be kilobytes and this is a histogram key.
    linked_fallback_reason:
      metadata?.linkedFallback === true && metadata?.linkedFallbackReason
        ? metadata.linkedFallbackReason.slice(0, 200)
        : undefined,
    compile_ms: timing?.compileMs !== undefined ? Math.round(timing.compileMs) : undefined,
    exec_ms: timing?.execMs !== undefined ? Math.round(timing.execMs) : undefined,
    scope: scopeInfo?.scope ?? "standard",
    scope_official: scopeInfo?.official ?? true,
    scope_reason: scopeInfo?.reason,
    strict: scopeInfo?.strict ?? "both",
    retried: retryInfo?.retried || undefined,
    retry_count: retryInfo?.retryCount || undefined,
  });
  fdWrite(jsonlFd, entry + "\n");
  canonicalRowCounts.set(file, (canonicalRowCounts.get(file) ?? 0) + 1);
  summary.total++;
  (summary as any)[status]++;
  if (!catCounts[category]) catCounts[category] = createEmptyCounts();
  (catCounts[category] as any)[status]++;
  catCounts[category].total++;

  if (errorCategory) {
    errorCategoryCounts[errorCategory] = (errorCategoryCounts[errorCategory] || 0) + 1;
  }
  if (status === "skip" && error) {
    skipReasonCounts[error] = (skipReasonCounts[error] || 0) + 1;
  }

  flushCount++;
  if (flushCount % 50 === 0) {
    try {
      fsyncSync(jsonlFd);
    } catch {}
  }

  if (status !== "pass") {
    throw new ConformanceError(status, error || status);
  }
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
  const proposalExclusionPaths: string[] = [];
  const officialExclusionPaths: string[] = [];
  let callbacksStarted = 0;
  let callbacksSettled = 0;
  const shardCompletionPath = getTest262ShardCompletionPath(JSONL_PATH, chunkIndex, totalChunks);

  const trackCallback = (callback: () => Promise<void>) => async () => {
    callbacksStarted++;
    try {
      return await callback();
    } finally {
      callbacksSettled++;
    }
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
    // #1957 — realm-contamination canary, default ON. Workers diff a broad
    // intrinsic surface after every test (~0.2ms) and request a recycle when
    // a test actually mutated shared realm state, so the next test gets a
    // pristine process instead of someone else's Array.prototype/JSON/
    // Iterator mutations (the order-dependent flip class that also poisoned
    // the in-realm TS compiler, #1862). Forks inherit this env. Set
    // TEST262_REALM_CANARY="" to disable, or "log" for measurement mode.
    if (!("TEST262_REALM_CANARY" in process.env)) {
      process.env.TEST262_REALM_CANARY = "recycle";
    }
    pool = new CompilerPool(POOL_SIZE, "unified");
    console.log(
      `Chunk ${chunkIndex + 1}/${totalChunks}: ${myTests.length} tests, est ${Math.round(chunk.weightMs / 1000)}s, ${POOL_SIZE} unified fork workers (realm canary: ${process.env.TEST262_REALM_CANARY || "off"})`,
    );
  }, 30_000);

  afterAll(() => {
    // Snapshot this before pool shutdown: a shutdown can make queued work
    // disappear without ever entering its callback, and that must remain an
    // incomplete shard rather than looking settled after teardown.
    const allCallbacksSettledBeforePoolShutdown =
      callbacksStarted === registeredPaths.length && callbacksSettled === registeredPaths.length;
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
          closeSync(jsonlFd);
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

      const ecEntries = Object.entries(errorCategoryCounts).sort((a, b) => b[1] - a[1]);
      if (ecEntries.length > 0) {
        console.log(`\nError categories:`);
        for (const [cat, count] of ecEntries) {
          console.log(`  ${cat}: ${count}`);
        }
      }

      const skipEntries = Object.entries(skipReasonCounts).sort((a, b) => b[1] - a[1]);
      if (skipEntries.length > 0) {
        console.log(`\nUnsupported features (skipped):`);
        for (const [reason, count] of skipEntries) {
          console.log(`  ${reason}: ${count}`);
        }
      }

      console.log(
        `\nTest262 chunk ${chunkIndex + 1}/${totalChunks}: ${summary.total} total — ${summary.pass} pass, ${summary.fail} fail, ${summary.compile_error} CE, ${summary.skip} skip`,
      );
      if (retriesUsed > 0) {
        console.log(`Compile-timeout retries (#1589): ${retriesUsed}/${MAX_RETRIES_PER_SHARD} used`);
      }
      if (poisonRetriesUsed > 0) {
        console.log(`Poison-error retries (#1862): ${poisonRetriesUsed} used`);
      }

      const canonicalVerdicts = registeredPaths.reduce((count, path) => count + (canonicalRowCounts.get(path) ?? 0), 0);
      const completion = {
        schema: "test262-shard-completion-v2",
        runTimestamp: RUN_TIMESTAMP,
        chunkIndex,
        chunkTotal: totalChunks,
        target: TEST262_TARGET ?? "gc",
        registeredTests: registeredPaths.length,
        registeredPaths,
        // Keep recordedRows for the existing artifact readers while naming the
        // invariant explicitly for new validators.
        recordedRows: canonicalVerdicts,
        canonicalVerdicts,
        exclusions: {
          proposal: { count: proposalExclusionPaths.length, paths: [...proposalExclusionPaths].sort() },
          official: { count: officialExclusionPaths.length, paths: [...officialExclusionPaths].sort() },
        },
        callbacksStarted,
        callbacksSettled,
        allCallbacksSettled: allCallbacksSettledBeforePoolShutdown,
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
    })();
  }, 10_000);

  for (const [category, tests] of byCategory) {
    // describe.concurrent lets vitest run it() blocks within this describe up
    // to `maxConcurrency` at a time (set in vitest.config.ts). Without it,
    // vitest runs tests sequentially within a describe, starving the
    // CompilerPool of work and stretching runs from ~15 min to 150+ min.
    describe.concurrent(`test262: ${category}`, () => {
      for (const { filePath, relPath } of tests) {
        it(
          relPath,
          trackCallback(async () => {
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
              opts: Parameters<CompilerPool["runTest"]>[1],
              timeoutMs: number,
            ): Promise<TestResult> => {
              const run = (selfChecks: boolean, limitMs: number) =>
                pool!.runTest(jobSource, { ...opts, preparedSelfChecks: selfChecks }, limitMs);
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
              if (scopeInfo.scope === "proposal") proposalExclusionPaths.push(relPath);
              else officialExclusionPaths.push(relPath);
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
            const harnessAssembly = assembleOriginalHarness(source, meta);
            // (#3461) Fast native-harness oracle (host lane). When active, the
            // worker path below compiles ONLY `bindingShim + body` and runs the
            // harness prefix natively. The in-process FIXTURE path (rare, ~172
            // multi-module tests) keeps the honest whole-assembly compile — it
            // has no native runInContext step — so those rows stay honest even
            // in a fast run. When the flag is off, `nativeAssembly` is null and
            // nothing below diverges from the honest path (AC#2).
            const nativeAssembly =
              !REQUIRED_PREPARED && NATIVE_HARNESS_ORACLE ? assembleNativeHarness(source, meta) : null;
            // (#3451 slice 3) Linked-harness shadow oracle. The split is the
            // slice-1 one — strict-neutral prefix + body-only unit — so the
            // primary and strict-rerun variants reuse ONE provider artifact.
            // `raw` tests carry no harness and bypass the provider entirely,
            // exactly as the artifact model requires. The in-process FIXTURE
            // path keeps the honest compile (it has no provider seam), so those
            // rows stay honest even in a linked run.
            const linkedAssembly =
              !REQUIRED_PREPARED && LINKED_HARNESS_ORACLE ? assembleLinkedHarness(source, meta) : null;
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
              (meta.negative.phase === "parse" ||
                meta.negative.phase === "early" ||
                meta.negative.phase === "resolution");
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
              // Fixture tests are rare — compile in-process
              try {
                if (Object.prototype.hasOwnProperty.call(fixtureGraph.fixtureFiles, fixtureGraph.entryFile)) {
                  throw new Error(`fixture graph collides with entry file: ${fixtureGraph.entryFile}`);
                }
                const vfiles: Record<string, string> = {
                  ...fixtureGraph.fixtureFiles,
                  [fixtureGraph.entryFile]: compileSource,
                };
                const multiCompile = await getCompileMulti();
                const result = await multiCompile(vfiles, fixtureGraph.entryFile, {
                  skipSemanticDiagnostics: true,
                  // #6776: this path instantiates and classifies the bytes itself; the library default would turn the negative-test arm's compile failure into an incidental pass (see #2920).
                  validate: false,
                  target: TEST262_TARGET,
                  inferModuleStrictArguments,
                  scriptGoal,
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
                    if (negativeCompileErrorMatches(meta.negative!.type, codes, detail)) {
                      recordResult(
                        relPath,
                        category,
                        "pass",
                        undefined,
                        undefined,
                        scopeInfo,
                        undefined,
                        compileRecordMetadata,
                      );
                    } else {
                      recordResult(
                        relPath,
                        category,
                        "compile_error",
                        `expected ${meta.negative!.type} but compiler rejected for an unrelated reason: ${detail || "unknown"}`,
                        undefined,
                        scopeInfo,
                        undefined,
                        compileRecordMetadata,
                      );
                    }
                  } else {
                    const errMsg = result.errors.map((e: any) => `L${e.line}:${e.column} ${e.message}`).join("; ");
                    recordResult(
                      relPath,
                      category,
                      "compile_error",
                      errMsg,
                      undefined,
                      scopeInfo,
                      undefined,
                      compileRecordMetadata,
                    );
                  }
                  return;
                }
                // Execute the compiled binary in-process (fixture tests are rare,
                // in-process execution is acceptable for 172 tests).
                const hostImportError = standaloneHostImportError(TEST262_TARGET, compileRecordMetadata.imports);
                if (hostImportError) {
                  recordResult(
                    relPath,
                    category,
                    "compile_error",
                    hostImportError,
                    undefined,
                    scopeInfo,
                    undefined,
                    compileRecordMetadata,
                  );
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
                    target: TEST262_TARGET,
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
                    throw new Error(
                      `expected ${meta.negative!.phase} ${meta.negative!.type} but compilation succeeded`,
                    );
                  }
                  if (isRuntimeNegative) throw originalHarnessNoThrow;
                  if (harnessAssembly.async) {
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
                      linkedPeerExports(TEST262_TARGET, result, importObj),
                      appendFixtureOutput,
                    );
                    const marker = (prefix: string) => fixtureOutput.find((line) => line.includes(prefix));
                    const deadline = Date.now() + 1_000;
                    while (
                      Date.now() < deadline &&
                      !marker("Test262:AsyncTestComplete") &&
                      !marker("Test262:AsyncTestFailure")
                    ) {
                      await new Promise((resolveTurn) => setTimeout(resolveTurn, 10));
                    }
                    const failure = marker("Test262:AsyncTestFailure");
                    if (failure) throw new Error(failure);
                    if (!marker("Test262:AsyncTestComplete")) {
                      const detail =
                        drainError != null
                          ? `async continuation threw before completion: ${extractWasmExceptionMessage(
                              drainError,
                              instance,
                            )}`
                          : "async completion marker not observed";
                      throw new Error(detail);
                    }
                  }
                  recordResult(
                    relPath,
                    category,
                    "pass",
                    undefined,
                    undefined,
                    scopeInfo,
                    undefined,
                    reachedRecordMetadata,
                  );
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
                    recordResult(
                      relPath,
                      category,
                      "fail",
                      `expected runtime ${meta.negative!.type} but execution succeeded`,
                      undefined,
                      scopeInfo,
                      undefined,
                      execRecordMetadata,
                    );
                  } else if (
                    isRuntimeNegative &&
                    runtimeNegativeThrowAccepted(execErr, readThrownValue(execErr, { instance: fixtureInstance }), {
                      expectedErrorType: meta.negative!.type,
                      prepared: REQUIRED_PREPARED,
                    })
                  ) {
                    // A throw from the start function IS the expected runtime
                    // error for a runtime-negative test.
                    recordResult(
                      relPath,
                      category,
                      "pass",
                      undefined,
                      undefined,
                      scopeInfo,
                      undefined,
                      execRecordMetadata,
                    );
                  } else if (isNegative) {
                    // (#2920) STRICT compile-SUCCEEDED arm (fixture path). The
                    // compiler emitted no diagnostic, so the expected
                    // parse/early error was NOT detected at compile time. An
                    // incidental Wasm validation / start-function throw is not
                    // spec-conformant detection => fail (was scored `pass`).
                    // Intentional verdict tightening (plan/issues/2920).
                    const { status, error } = negativeCompileSucceededVerdict(
                      meta.negative!.type,
                      meta.negative!.phase,
                    );
                    recordResult(relPath, category, status, error, undefined, scopeInfo, undefined, execRecordMetadata);
                  } else {
                    recordResult(
                      relPath,
                      category,
                      "fail",
                      String(execErr),
                      undefined,
                      scopeInfo,
                      undefined,
                      execRecordMetadata,
                    );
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
                recordResult(
                  relPath,
                  category,
                  "compile_error",
                  e.message ?? String(e),
                  undefined,
                  scopeInfo,
                  undefined,
                  { reachedTest: false },
                );
              }
              return;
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
            const runHarnessSource = (variantSource: string, label: string) =>
              runWorkerTest(
                variantSource,
                {
                  isNegative: isNegative || false,
                  isRuntimeNegative: isRuntimeNegative || false,
                  expectedErrorType: meta.negative?.type,
                  negativePhase: meta.negative?.phase,
                  originalHarness: true,
                  asyncTest: harnessAssembly.async,
                  wasmPath,
                  metaPath,
                  label,
                  target: TEST262_TARGET,
                  ...(REQUIRED_PREPARED
                    ? {
                        wholeProgram: REQUIRED_REQUEST,
                        fixtureFiles: fixtureGraph.fixtureFiles,
                        entryFile: fixtureGraph.entryFile,
                        requiresEntrySelfImportGraph: fixtureGraph.requiresEntrySelfImportGraph || selfModuleImport,
                      }
                    : {}),
                  inferModuleStrictArguments,
                  scriptGoal,
                  temporal: needsTemporal,
                  ...nativeHarnessOpts,
                  ...linkedHarnessOpts,
                },
                COMPILE_TIMEOUT_MS,
              );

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
              recordResult(
                relPath,
                category,
                "pass",
                undefined,
                timing,
                scopeInfo,
                undefined,
                metadataFromWorkerResult(r, true),
              );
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
                poisonRetriesUsed++;
                const retry = await runRetrySerial(() =>
                  runWorkerTest(
                    compileSource,
                    {
                      isNegative: isNegative || false,
                      isRuntimeNegative: isRuntimeNegative || false,
                      expectedErrorType: meta.negative?.type,
                      negativePhase: meta.negative?.phase,
                      originalHarness: true,
                      asyncTest: harnessAssembly.async,
                      wasmPath,
                      metaPath,
                      label: relPath + " [poison retry]",
                      target: TEST262_TARGET,
                      ...(REQUIRED_PREPARED
                        ? {
                            wholeProgram: REQUIRED_REQUEST,
                            fixtureFiles: fixtureGraph.fixtureFiles,
                            entryFile: fixtureGraph.entryFile,
                            requiresEntrySelfImportGraph: fixtureGraph.requiresEntrySelfImportGraph || selfModuleImport,
                          }
                        : {}),
                      inferModuleStrictArguments,
                      scriptGoal,
                      temporal: needsTemporal,
                      ...nativeHarnessOpts,
                      // (#6723 D2) `compileSource` is the linked BODY-ONLY unit
                      // in a linked run; retrying it without the descriptor
                      // compiled the body with no harness at all, so every
                      // retried row scored `verifyProperty is not defined`.
                      ...linkedHarnessOpts,
                    },
                    RETRY_TIMEOUT_MS,
                  ),
                );
                const retryTiming = { compileMs: retry.compileMs, execMs: retry.execMs };
                const retryInfo = { retried: true, retryCount: 1 };

                if (retry.status === "pass") {
                  recordResult(
                    relPath,
                    category,
                    "pass",
                    undefined,
                    retryTiming,
                    scopeInfo,
                    retryInfo,
                    metadataFromWorkerResult(retry, true),
                  );
                  return;
                }
                if (retry.status === "fail") {
                  const error = retry.error ? adjustErrorLines(retry.error, lineAdjustOffset) : "fail after retry";
                  recordResult(
                    relPath,
                    category,
                    "fail",
                    error,
                    retryTiming,
                    scopeInfo,
                    retryInfo,
                    metadataFromWorkerResult(retry, true),
                  );
                  return;
                }

                const retryError = retry.error ? adjustErrorLines(retry.error, lineAdjustOffset) : retry.status;
                recordResult(
                  relPath,
                  category,
                  retry.status,
                  retryError,
                  retryTiming,
                  scopeInfo,
                  retryInfo,
                  metadataFromWorkerResult(retry, false),
                );
                return;
              }

              // #1589 — auto-retry compile_timeout in isolation. Most CI
              // timeouts are fork-pool contention flakes that pass in <300 ms
              // when not competing with siblings. Retry once with a tighter
              // ceiling, serialized via a per-shard mutex. Capped at
              // MAX_RETRIES_PER_SHARD so a broken pool doesn't blow up the
              // shard's wall time.
              if (r.status === "compile_timeout" && retriesUsed < MAX_RETRIES_PER_SHARD) {
                retriesUsed++;
                const retry = await runRetrySerial(() =>
                  runWorkerTest(
                    compileSource,
                    {
                      isNegative: isNegative || false,
                      isRuntimeNegative: isRuntimeNegative || false,
                      expectedErrorType: meta.negative?.type,
                      negativePhase: meta.negative?.phase,
                      originalHarness: true,
                      asyncTest: harnessAssembly.async,
                      wasmPath,
                      metaPath,
                      label: relPath + " [retry]",
                      target: TEST262_TARGET,
                      ...(REQUIRED_PREPARED
                        ? {
                            wholeProgram: REQUIRED_REQUEST,
                            fixtureFiles: fixtureGraph.fixtureFiles,
                            entryFile: fixtureGraph.entryFile,
                            requiresEntrySelfImportGraph: fixtureGraph.requiresEntrySelfImportGraph || selfModuleImport,
                          }
                        : {}),
                      inferModuleStrictArguments,
                      scriptGoal,
                      temporal: needsTemporal,
                      ...nativeHarnessOpts,
                      // (#6723 D2) `compileSource` is the linked BODY-ONLY unit
                      // in a linked run; retrying it without the descriptor
                      // compiled the body with no harness at all, so every
                      // retried row scored `verifyProperty is not defined`.
                      ...linkedHarnessOpts,
                    },
                    RETRY_TIMEOUT_MS,
                  ),
                );
                const retryTiming = { compileMs: retry.compileMs, execMs: retry.execMs };
                const retryInfo = { retried: true, retryCount: 1 };

                if (retry.status === "pass") {
                  recordResult(
                    relPath,
                    category,
                    "pass",
                    undefined,
                    retryTiming,
                    scopeInfo,
                    retryInfo,
                    metadataFromWorkerResult(retry, true),
                  );
                  return;
                }
                if (retry.status === "fail") {
                  // Retry executed but assertions failed — record as a real
                  // fail with the retry error message (preserves the new
                  // signal rather than the timeout-shaped one).
                  const error = retry.error ? adjustErrorLines(retry.error, lineAdjustOffset) : "fail after retry";
                  recordResult(
                    relPath,
                    category,
                    "fail",
                    error,
                    retryTiming,
                    scopeInfo,
                    retryInfo,
                    metadataFromWorkerResult(retry, true),
                  );
                  return;
                }
                // compile_error or another compile_timeout on retry → record
                // the retry status (with retried flag) so we can distinguish
                // genuine-slow tests from flakes in baseline analysis.
                const retryError = retry.error ? adjustErrorLines(retry.error, lineAdjustOffset) : retry.status;
                recordResult(
                  relPath,
                  category,
                  retry.status,
                  retryError,
                  retryTiming,
                  scopeInfo,
                  retryInfo,
                  metadataFromWorkerResult(retry, false),
                );
                return;
              }

              const error = r.error ? adjustErrorLines(r.error, lineAdjustOffset) : r.status;
              recordResult(
                relPath,
                category,
                r.status,
                error,
                timing,
                scopeInfo,
                undefined,
                metadataFromWorkerResult(r, false),
              );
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

              recordResult(
                relPath,
                category,
                "fail",
                error,
                timing,
                scopeInfo,
                undefined,
                metadataFromWorkerResult(r, true),
              );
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
          }),
          // A sampled file may compile twice, once with the slow checks, and its strict rerun again (#8657).
          REQUIRED_PREPARED && runsPreparedSelfChecks(relPath) ? 3 * IT_TIMEOUT_MS : IT_TIMEOUT_MS,
        );
      }
    });
  }
}
