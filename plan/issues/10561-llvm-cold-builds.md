---
id: 10561
title: "Compile the native runtime alongside the LLVM program"
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: compiler
goal: standalone-mode
related: [10367]
---

# Native CLI build time

## Implementation Plan

Use one build description in src/native/build-executable.ts for the synchronous API and the CLI. Overlap one fresh runtime compilation with the LLVM work. Share compiler selection, object flags, cache keys, linking and cleanup. Keep the existing driver invocation for caller-supplied link options.

Test both optimization levels, with and without cached objects. Check that either compiler can fail without publishing a partial executable, that no compilation is left running on error and that a hit never bypasses current headers. Compare alternating fresh CLI processes and run each output.

## Change and simplification

Native CLI builds with `--cache-dir` start one runtime compilation before identifying the LLVM tool and reading or creating objects. Both jobs finish before linking or cleanup. Headers are still read on every invocation. Custom compiler commands, caller-supplied link arguments and builds without an object store retain the existing scheduling.

The synchronous builder and the CLI share preparation, flags, input order, atomic output and cleanup. Compiler recognition and diagnostics live in one place. A unique temporary output per build avoids sharing a filename between in-flight builds.

## Verification

On macOS arm64 with Node 24 and Apple clang 21, I alternated the CLI at 4e14766443 with the candidate. Each median covers six fresh processes for a string split, join and arithmetic program. I traced optimization flags, runtime compilations and LLVM cache hits, and executed every result. All 72 programs printed the expected line. The production command used `-O4 --prefer fast`, with the same Binaryen retry warning on both builds, and clang used `-O3`. Development used `-O0`.

| Native CLI with --cache-dir | Total median, ms | First through last clang call, ms |
| --- | ---: | ---: |
| Development, empty | 2250 → 2317 | 456 → 432 |
| Development, warm | 1338 → 1115 | 334 → 291 |
| Production, empty | 4275 → 3689 | 1800 → 1633 |
| Production, warm | 1267 → 1075 | 392 → 304 |

Cold production spent less time in the native step in six of six pairs. Cold development was mixed. The machine was under varying load. The unchanged single-invocation path without a cache gave total medians of 2093 → 2197 ms in development and 3481 → 3722 ms in production. An earlier prototype added separate clang invocations even without a cache. That cost extra time in development, so this change keeps the combined invocation there.

Four suites passed locally (30 tests, one Linux x64 case skipped on macOS), including CLI file operations and timers, CPU and cache invalidation, and a changed header on a warm build. A failed object read waits for the runtime and preserves the previous executable. TypeScript 7 type checking passed.

For a separate native comparison I captured each mode's exact Wasm input once. I alternated the synchronous and parallel builders eight times each, with a fresh in-memory object store per cold/warm pair. All 64 executables passed. Development medians were 394 → 351.5 ms cold (6/8 faster) and 252 → 203 ms warm (8/8). Production medians were 1559 → 1433.5 ms cold (8/8) and 326 → 239 ms warm (8/8).

## Browser regression check

The first merge group failed the required browser bundle guard. The shared clang helpers imported execFile, which the website does not export. The runtime compiler now owns that import in a native-only module. All three browser bundle tests and all eight LLVM cache and command tests passed together. Fresh CLI builds still overlapped both optimization levels and printed the expected line.
