import { availableParallelism, freemem } from "node:os";
import { defineConfig } from "vitest/config";
import { prebuiltSrc, testsOnSource } from "./scripts/lib/prebuilt-src.mjs";
import { resolveVitestMaxConcurrency } from "./scripts/test262-concurrency.mjs";

/**
 * (#6785) Per-fork V8 heap. Was 512 MB, at which `npx vitest run
 * tests/equivalence` died with "Reached heap limit" + ERR_IPC_CHANNEL_CLOSED
 * after ~100 files on a 4-core / 16 GB box, while `scripts/equivalence-gate.mjs`
 * (1024 MB forks) completes the same suite. The default now matches the gate;
 * the fork count below is capped by RAM so the larger heap cannot
 * oversubscribe a smaller box.
 */
const forkMaxOldSpaceSize = process.env.VITEST_FORK_MAX_OLD_SPACE_SIZE || "1024";

/**
 * (#4413) How many test files may run at once.
 *
 * This was hard-wired to 1, described as "the same strategy as the test262
 * chunk runner". It is not: test262's throughput comes from
 * `describe.concurrent` plus a CompilerPool of worker processes running
 * INSIDE one fork. The unit suite inherited the one-fork restriction without
 * that compensating mechanism — and **0 of its 2,928 files use
 * `describe.concurrent`**, so `maxConcurrency: 32` below does nothing for
 * them. The result was a strictly serial suite: one file at a time, one test
 * at a time, ~25% utilisation of a 4-core box.
 *
 * Measured on 24 representative files (4 cores / 16 GB), identical results
 * (155 passed / 9 failed) at every setting:
 *
 *   maxForks=1   229 s   1.00x
 *   maxForks=4   110 s   2.08x
 *   maxForks=8   116 s   1.97x   peak 5.7 GB of 16 GB
 *
 * So the OOM worry does not hold at these fork counts, and past 4 there is
 * nothing left to win on 4 cores. Default to `parallelism - 1`, leaving a
 * core for the editor/agent; `VITEST_MAX_FORKS` overrides.
 *
 * **test262 runs stay at 1**, and that part of the original reasoning IS
 * load-bearing: `run-test262-vitest.sh` hands vitest 16 shard files, each of
 * which spins up its own CompilerPool. Letting three of those run at once
 * would put ~9 compiler workers on 4 cores — oversubscribed, and the memory
 * profile the single-fork rule was actually protecting.
 */
const isTest262Run = Boolean(process.env.TEST262_TARGET || process.env.TEST262_RESULT_PREFIX);
/**
 * (#6785) Forks that fit in the RAM available right now, budgeting 1.5x the
 * V8 heap limit per fork (heap plus off-heap compiler/wasm buffers) — 1.5 GB
 * at the 1 GB default. On an idle 4-core / 16 GB box this leaves the
 * core-derived 3 forks alone; on a loaded or smaller box it shrinks the count
 * instead of letting the forks exhaust RAM together.
 */
const forksByRam = Math.floor(freemem() / ((Number(forkMaxOldSpaceSize) || 1024) * 1.5 * 1024 * 1024));
const maxForks = isTest262Run
  ? 1
  : Math.max(1, Number(process.env.VITEST_MAX_FORKS) || Math.min(availableParallelism() - 1, forksByRam));

const onSource = testsOnSource(import.meta.dirname);

export default defineConfig({
  test: {
    server: { deps: { external: [/\/\.test-src\//] } },
    // (#8614) The same settings twice: test files load `src/` prebuilt, except those that mock its modules.
    // Vitest does not hand `--poolOptions.*` flags to projects: `singleFork=true` still gives each file its own process,
    // which the prebuilt modules need, because Node keeps them loaded for the life of a process.
    projects: [
      {
        extends: true,
        plugins: [prebuiltSrc(import.meta.dirname)],
        test: { name: "prebuilt", include: ["tests/**/*.test.ts"], exclude: onSource },
      },
      { extends: true, test: { name: "source", include: onSource } },
    ],
    // (#7509) Only under the known-failures gate, which sets KNOWN_FAILURES_PROGRESS: hold each file open briefly so an
    // error a test schedules after its last hook still fires inside the worker and reaches the gate.
    setupFiles: process.env.KNOWN_FAILURES_PROGRESS ? ["./scripts/lib/known-failures-late-errors.mjs"] : [],
    // The dogfood upstream suites extract a real npm/git checkout under
    // `tests/dogfood/.<name>-upstream-suite/` (#3958 React, #3977 lit). Those
    // trees contain hundreds of the upstream project's OWN `*.test.ts` files,
    // which `tests/**/*.test.ts` happily collects — vitest then tries to run
    // them directly, against a browser harness they need and we do not provide,
    // and 44 files fail for reasons that have nothing to do with the compiler.
    // The suites are driven by their own `*-upstream-suite.test.ts` entry point;
    // the extracted tree is INPUT DATA, never a test target. Only visible once a
    // suite has run at least once in a given workspace, which is why it survived
    // a clean CI run.
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "tests/dogfood/.*-upstream-suite/**",
      "tests/dogfood/.*-implementation/**",
      "tests/dogfood/.*-upstream-suite-impl/**",
    ],
    pool: "forks",
    poolOptions: {
      forks: {
        // Each test file gets its own fork process — when it finishes, the OS
        // reclaims all memory. See the `maxForks` derivation above for why
        // this is no longer pinned to 1 outside test262 runs.
        singleFork: false,
        maxForks,
        minForks: 0,
        execArgv: [`--max-old-space-size=${forkMaxOldSpaceSize}`, "--expose-gc"],
      },
    },
    // Unit tests retain the 32-callback default. Test262 callbacks are bounded
    // by the same COMPILER_POOL_SIZE used by tests/test262-shared.ts; queueing
    // 32 Vitest timeout clocks behind a one- or two-worker pool can abandon the
    // tail of a shard before it records its verdict.
    maxConcurrency: isTest262Run ? resolveVitestMaxConcurrency(process.env) : 32,
    // 35s — must sit above the compiler's internal 30s timeout so that
    // `compile_timeout` status can be recorded before vitest force-kills the
    // test. With describe.concurrent (see PR #14), a 10s ceiling flipped
    // tests from pass→compile_timeout under CPU contention (issue #1171).
    // (#8896) A program that prints an object compiles the console library, 10 to 20 seconds alone and more than a minute
    // beside other tests.
    testTimeout: isTest262Run ? 35_000 : 120_000,
    hookTimeout: isTest262Run ? 10_000 : 120_000,
    // (#7380) Tests run the Prepared path's self-checks, which a production compile skips
    // (src/shared/contracts/prepared-validation.ts). `JS2WASM_VALIDATE_PREPARED=0` turns them off for a measurement.
    env: {
      JS2WASM_VALIDATE_PREPARED: process.env.JS2WASM_VALIDATE_PREPARED ?? "1",
    },
  },
});
