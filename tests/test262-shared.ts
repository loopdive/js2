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
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { afterAll, beforeAll, describe, it } from "vitest";
import {
  CompilerPool,
  type RunTestOptions,
  test262CompilerResultMetadata,
  type TestResult,
} from "../scripts/compiler-pool.js";
import { runsPreparedSelfChecks, runWithPreparedSelfCheckSample } from "../scripts/test262-prepared-self-checks.mjs";
import { requireTest262CompilerPath } from "../scripts/test262-compiler-path.mjs";
import { test262ResultPrefix } from "../scripts/test262-lane.mjs";
import { resolveTest262PoolSize } from "../scripts/test262-concurrency.mjs";
import { getTest262ShardCompletionPath } from "../scripts/validate-test262-completeness.mjs";
import { isPoisonCompileError } from "../scripts/test262-poison-error.mjs";
import {
  classifyTestScope,
  discoverTest262TestFiles,
  getTest262ExactManifestFile,
  matchesPathFilter,
  parseMeta,
  rowFailureText,
  shouldSkip,
  test262FixtureRelativePath,
  test262RowJob,
  type Test262Scope,
} from "./test262-runner.js";
import { createTest262Recorder, type RecordMetadata, RUN_TIMESTAMP } from "./test262-recorder.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";

// Prevent unhandled Promise rejections from crashing the vitest fork.
process.on("unhandledRejection", () => {});

// ── Slow-test priority map ─────────────────────────────────────────
// Maps test path (relative to test262/, e.g. "test/built-ins/Array/.../foo.js")
// to its measured compile+exec wall time in ms for the active target. Used
// inside `runTest262Chunk` to assign tests to weighted shards and then sort
// each shard's test list by descending duration so the slow tests run FIRST.
// Tests absent from the map get `DEFAULT_TEST_WEIGHT_MS` for shard assignment
// and sort behind the timed ones.
//
const SLOW_TESTS = join(import.meta.dirname ?? ".", "test262-slow-tests-standalone.json");
const slowTestDurationMs = new Map(
  Object.entries((JSON.parse(readFileSync(SLOW_TESTS, "utf-8")) as { tests: Record<string, number> }).tests),
);
const parsedDefaultTestWeightMs = parseInt(process.env.TEST262_DEFAULT_TEST_WEIGHT_MS || "250", 10);
const DEFAULT_TEST_WEIGHT_MS = Number.isFinite(parsedDefaultTestWeightMs)
  ? Math.max(1, parsedDefaultTestWeightMs)
  : 250;

requireTest262CompilerPath(process.env.TEST262_COMPILER_PATH);

const TARGETS = ["standalone", "wasi", "linear"] as const;
const TEST262_TARGET = (() => {
  const raw = process.env.TEST262_TARGET || "standalone";
  const target = TARGETS.find((name) => name === raw);
  if (target === undefined) throw new Error(`Invalid TEST262_TARGET: ${raw}; expected ${TARGETS.join(", ")}`);
  return target;
})();

// ── Pool setup ─────────────────────────────────────────────────────

const POOL_SIZE = resolveTest262PoolSize(process.env);

// (#2928 E6) Per-test vitest timeout. It measures POOL-QUEUE WAIT as well as
// the test's own run: when a slow cluster occupies every pool worker, queued
// tests blow this limit and vitest kills them WITHOUT a jsonl row — the run silently under-reports its own denominator (measured: 202 of
// 816 eval-code rows missing at 2 workers). Raise via env for slow-cluster
// sweeps. The default stands above the compile ceiling (#8908).
const IT_TIMEOUT_MS = parseInt(process.env.TEST262_IT_TIMEOUT_MS || "300000", 10);

let pool: CompilerPool | null = null;

// ── Compile-timeout retry (#1589) ──────────────────────────────────
// CI fork-pool contention makes tests show `compile_timeout` when in isolation they pass in <300 ms. Per the #1589 investigation,
// 95/100 baseline timeouts are this kind of flake. On a `compile_timeout`
// result, we re-run the test serially (`retryTimeoutMs`). If it
// passes, we record `pass` with `retried: true`. If it still times out or
// fails, we record the (new) failure. A per-shard counter caps retries at
// MAX_RETRIES_PER_SHARD so a systemically broken pool doesn't add
// MAX_RETRIES times the ceiling of wall time.
const MAX_RETRIES_PER_SHARD = 10;
// #7537 — the per-compile ceiling. The single-worker re-check of a watched
// compile_timeout sets its own (scripts/test262-recheck.sh).
const COMPILE_TIMEOUT_MS = Number(process.env.TEST262_COMPILE_TIMEOUT_MS) || 120_000;
// #9837 — a program can need more than a tighter ceiling: `Intl.DateTimeFormat` in a program with a
// second realm takes 51 s alone, and beside linear memory its first run shares one ceiling with that compile. Linear
// memory keeps the tighter one: hundreds of its files time out, and each retry would hold up its shard.
const retryTimeoutMs = ({ target }: Lane): number => (target === "linear" ? 40_000 : COMPILE_TIMEOUT_MS);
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
function createLane(target: (typeof TARGETS)[number], prefix: string, asNative = false) {
  return { target, asNative, recorder: createTest262Recorder(prefix), retriesUsed: 0, poisonRetriesUsed: 0 };
}
type Lane = ReturnType<typeof createLane>;

const RESULT_PREFIX = process.env.TEST262_RESULT_PREFIX || test262ResultPrefix(TEST262_TARGET);
/** (#9668) Whether the run measures linear memory too. Both targets run the program of one preparation. */
const BESIDE_LINEAR = process.env.TEST262_BESIDE_LINEAR === "1";
if (BESIDE_LINEAR && TEST262_TARGET !== "standalone")
  throw new Error("TEST262_BESIDE_LINEAR needs TEST262_TARGET=standalone");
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
    ...(result.abortBodies ? { abortBodies: result.abortBodies } : {}),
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

// ── Test generation ─────────────────────────────────────────────────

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

type WorkerOptions = Omit<RunTestOptions, "target" | "asNative">;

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

/** Compile and run one test for one lane, and record its row. Throws for every verdict but a pass. */
async function runTest262File({
  test: { category, filePath, relPath },
  lane,
  exactManifestFile,
  includeProposals,
  excluded,
  programs,
}: FileRun): Promise<void> {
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
        : pool!.runTest(jobSource, { ...job, target: lane.target, asNative: lane.asNative }, limitMs);
    };
    const result = await runWithPreparedSelfCheckSample(relPath, timeoutMs, run);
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
  // the physical pathname.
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
      lane.recorder.record(relPath, category, "skip", filter.reason, undefined, scopeInfo);
      return;
    }
  }

  // (#3370) The literal upstream harness assembly: a rewritten source is no conformance oracle.
  const harnessAssembly = assembleOriginalHarness(source, meta);
  let compileSource = harnessAssembly.primary.source;
  let lineAdjustOffset = harnessAssembly.primary.bodyLineOffset;

  const job = test262RowJob(source, meta, category, test262FixtureRelativePath(filePath, relPath, exactManifestFile));
  const runSource = (label: string, timeoutMs: number, shared?: SharedPrograms) =>
    runWorkerTest(compileSource, { ...job, label }, timeoutMs, shared);

  let r = await runSource(relPath, COMPILE_TIMEOUT_MS, programs);
  if (r.status === "pass" && harnessAssembly.strictRerun) {
    const primary = r;
    compileSource = harnessAssembly.strictRerun.source;
    lineAdjustOffset = harnessAssembly.strictRerun.bodyLineOffset;
    const primaryIdentity = baseWorkerMetadata(primary);
    primaryVariantIdentity = primaryIdentity;
    const strictResult = await runSource(`${relPath} [strict rerun]`, COMPILE_TIMEOUT_MS, programs);
    r = {
      ...strictResult,
      ...(strictResult.status === "pass"
        ? {}
        : { error: `strict rerun: ${strictResult.error ?? strictResult.status}` }),
      compileMs: (primary.compileMs ?? 0) + (strictResult.compileMs ?? 0),
      execMs: (primary.execMs ?? 0) + (strictResult.execMs ?? 0),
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

  // Two kinds of verdict say nothing about the test, so it runs once more, alone, and the second verdict counts:
  // #1862, #1957: a poison-class error, which an earlier test of the same worker can cause. The worker asked to
  // be replaced, so the retry gets a clean one.
  // #1589: a compile_timeout, mostly contention in the pool. Capped, so that a broken pool ends.
  const poisoned = (r.status === "compile_error" || r.status === "fail") && isPoisonCompileError(r.error);
  const timedOut = r.status === "compile_timeout" && lane.retriesUsed < MAX_RETRIES_PER_SHARD;
  const retried = poisoned || timedOut;
  if (retried) {
    if (poisoned) lane.poisonRetriesUsed++;
    else lane.retriesUsed++;
    r = await runRetrySerial(() =>
      runSource(`${relPath} [${poisoned ? "poison retry" : "retry"}]`, retryTimeoutMs(lane)),
    );
  }

  let error: string | undefined;
  if (r.status === "fail" && !retried) error = rowFailureText(r, source, meta);
  else if (r.status !== "pass")
    error = r.error ? adjustErrorLines(r.error, lineAdjustOffset) : r.status === "fail" ? "fail after retry" : r.status;
  lane.recorder.record(
    relPath,
    category,
    r.status,
    error,
    { compileMs: r.compileMs, execMs: r.execMs },
    scopeInfo,
    retried ? { retried, retryCount: 1 } : undefined,
    metadataFromWorkerResult(r, r.status === "pass" || r.status === "fail"),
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
  // rather than max + sum-of-tail. See tests/test262-slow-tests-standalone.json for the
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
    pool = new CompilerPool(POOL_SIZE);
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
        const target = lane.asNative ? "native" : lane.target;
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
        const compiles = LANES.length * (runsPreparedSelfChecks(test.relPath) ? 3 : 1);
        it(test.relPath, () => runOnLanes(test), compiles * IT_TIMEOUT_MS);
      }
    });
  }
}
