---
id: 10013
title: "A quick build loses unused conversions and proper tail calls"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir, backend
goal: test262-conformance
sprint: current
parent: 8538
related: [9354, 9477, 8731, 9482]
---

# A quick build that computes what every build computes

## Problem

`prefer: "quick-build"` ([9354](9354-quick-build-preference.md)) promises the results of every other build. Three passes it
left out are needed for that:

- **Unused conversions were lost.** `isFinite(o)`, `~o`, `o * 1`, `o < 1`, `` `${o}` `` or `Math.abs(o)` as a statement did
  not call `o.valueOf`, so its error or side effect was missing. `src/ir/lower-generic.ts` makes a value where it is used,
  and makes no dead pure value. The conversion was an operand of one, so it was not made either. Dead-code elimination
  takes the dead value away first, and the conversion then stands alone.
- **No proper tail calls.** A strict tail recursion of 100,000 steps ended with a RangeError. The pass that makes
  `return_call` ([8731](8731-prepared-proper-tail-calls.md)) runs behind the optimizer's passes. A program on a compiled
  library had none either, in any build.
- **No second realm.** `$262.createRealm()` answered the program's own realm. `copyRealms`
  ([8781](8781-second-realm-for-the-test262-host.md)) makes the others in the finished module.

## Implementation Plan

- `src/ir/prepared-program/program-middleend-ir.ts`: a quick build runs the existing `deadCode` over each function.
- `src/compiler/prepared-lowering.ts`: a quick build and a program on a library call `finalizeWithoutPasses`, the existing
  `copyRealms` and `replaceTailFrames` beside `finalizeInternalGcProgram`. Both give up the code columns ([9923](9923-final-steps-search-wasm-code-in-columns.md))
  through one `forgettingCode`: a process that only makes quick builds would otherwise keep about 14 MB of each.
- `src/backend/wasmgc/program/tail-frames.ts`: no more exception for results that are extern references, which is what
  modules without the optimizer's passes use. The exception came from Wasmtime 47 losing such a value across
  `return_call`. Seven programs with such chains, one of them making garbage all the time, answer in Wasmtime 47.0.1 and
  51.0.0 (reference counting and copying collectors) what the default build answers.
- The programs of the test of issue 8731 move to `tests/helpers/tail-call-programs.ts`, for both tests.

Acceptance: no new pass and no copy of one; quick builds agree with Node on the tests' programs, alone and on a compiled
library; the default build keeps its bytes, except on a library, where it gets the tail calls; no memory is kept.

Test: `tests/issue-10013-quick-build-results.test.ts`.

## Result (2026-12-27, 4-core cloud container)

- Thirteen conversions whose result nothing uses, at the top level and in a function: the quick build called `valueOf` 0
  times for seven of the twelve first tried, now once for all, as Node does. The same on the compiled console library.
- Eight kinds of tail recursion of 100,000 steps end in quick builds for WasmGC, alone and on the library; the ones in the
  test also end for linear memory.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the bytes of main `ef1956a9b`.
- Cost, median of 10 warm quick builds, two rounds each: 286 and 294 ms on main against 315 and 307 ms, 273 and 276
  against 294 and 290, 551 and 569 against 596 and 585. That is 3 to 10 %. The programs grow by about 1 %.
- Live heap after 40 quick builds in one process: 348 MB on main, 353 MB here; buffers 69 MB on both.
- The 46 test262 files that only quick builds failed on 2026-12-27, sloppy and strict: main `ef1956a9b` passes 6, this branch
  46, also with the compiled library for programs that print objects.

## Reads whose value nothing uses (2026-12-27)

The first fault above also hid property reads. `o.z;` with a getter `z` that sets a variable to `undefined` left the
variable as it was: a quick build of `f7c9fd57d` did it, one of `d2091fe61`, which has this issue's change, does not. Other
builds never did. The test now reads getters of objects, classes and prototypes, a Proxy, `null` and `undefined`. 75 small
programs with unused reads and conversions agree with Node in quick builds for WasmGC and linear memory, and in the default
build for linear memory.
