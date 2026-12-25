---
id: 9354
title: "A build for programs that run once: --prefer quick-build, and the times of the js2 executable"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: cli
goal: test262-conformance
sprint: current
related: [9027, 9316, 9338, 8538]
---

# A build for programs that run once

`js2 file.js` compiles a program, runs it and ends. The passes over the IR pay off only in a program that runs for a
while, and a test runs for milliseconds. A test runner also wants to know what a file spent on compiling and on running.

## Implementation Plan

- **No second switch.** `prefer` (#9027) already says what a build spends on speed, and `BuildLimits` is the one place
  that turns it into limits. It gets the value `"quick-build"` and the limit `optimizes`. `-O0` can't carry it:
  `optimize: false` is what the API and the test262 runner use by default, and it means "no Binaryen" only.
- `optimizePreparedIrProgramIr` leaves out its passes when `optimizes` is false. What every build needs stays: the check
  of tagged unions, the population check, and the encoding, ownership and escape facts that the backends read. Both ways
  share `withCheckedUnions` and `finishOptimization`, cut out of the function, so nothing is copied.
- `requestedOptimization` asks nothing of Binaryen for such a build.
- The executable gets `--prefer` and `--times` (one line on stderr), and reads its options with Node's `parseArgs` in
  place of its own loop.

Acceptance: without the setting every byte stays; with it every program computes the same; the default does not change.

## Result (2026-12-25, 4-core cloud container)

- **Same bytes without it:** 805 of 805 programs of `scripts/prepared-byte-identity.mts`, against b72261a85.
- **Same results with it:** 201 test262 files (every 270th), each compiled both ways by the executable: same exit code
  and output for all, 159 of them exit with 0. Time for all, three at once: 1,524 s without, 1,232 s with (19 % less).
- Seconds per file, one at a time: small 2.0 and 1.8; typed arrays 7.0 and 5.8; a Temporal file 8.9 and 7.1; one with
  `temporalHelpers.js` 22.8 and 16.7.
- After the merge with main `f57984a02` (with #9187, which made both builds faster), a quick build verifies its finished
  functions like every other build. 61 files (every 900th) agree again: 339 s without, 289 s with (15 % less). Compiling
  one at a time: 5.2 and 4.4 s with `propertyHelper.js`, 7.2 and 5.7 s for a Temporal file, 21.3 and 16.0 s with
  `temporalHelpers.js`.
