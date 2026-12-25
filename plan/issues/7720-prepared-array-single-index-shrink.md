---
id: 7720
title: "Specialize ArraySetLength when exactly one index can be deleted"
status: done
completed: 2026-12-07
pr: 7826
sprint: current
created: 2026-12-03
updated: 2026-12-04
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
goal: ir-full-coverage
depends_on: []
---

# Specialize ArraySetLength when exactly one index can be deleted

## Evidence

On the local Acorn standalone self-parse profile, 262 of the 292 samples in array definition came through the closing-bracket context callback. `pop()` deletes the last property and sets the new length. The existing length setter enumerates the property table twice even when the candidate range contains a single index.

The audit used the local Acorn worktree based on `20041898706b` on 2026-12-03. It includes local prepared-IR work. Profile counts apply to that build.

## Implementation

After validating the descriptor, coercing the requested length and recording the provisional length, format the single candidate as an unsigned array index. Delete the own property through the realm operation. On failure restore the length and apply the requested writable flag using the common finalization path. Retain the general deletion algorithm for larger ranges.

## Acceptance

Run the array descriptor and pop regressions, including holes, inherited fields, non-configurable elements, reentrant coercion and indices above 2³¹. Compare the same standalone Acorn artifact configuration before and after the change, with V8 and legacy controls.

## Local verification on 2026-12-03

The WasmGC realm reserves the unsigned index-key formatter for arrays. The one-element branch uses the existing own-property deletion operation. Larger shrinks still use the descriptor-aware table scans. Seven focused standalone tests passed, including a non-configurable last element, deferred writable changes, holes or inherited elements, reentrant length coercion and the largest valid array index.

The combined validation also ran nine original Test262 files in strict and non-strict mode before and after the patch set. All 18 comparisons passed with verified Prepared Standalone WasmGC execution. Two ES2016 files cover pop near the safe-integer limit. On five compatibility fixtures, JS-host and ordinary standalone output were byte-identical across both snapshots (ten comparisons).

## Acorn measurement on 2026-12-03

Two independent rounds of 21 interleaved O4 self-parses on Apple M4 / Node 25.9.0 used pinned Acorn 8.16.0 (230,975 source bytes, SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`). The second round reversed lane order. Each lane had a checked first parse and five warmups. The array-only median was 423.06 / 419.44 ms versus 444.22 / 447.55 ms at the staged baseline. Array-only won 32 of 42 pairs. With all four changes the median was 422.41 / 423.72 ms, compared with 89.38 / 90.84 ms on the old direct path and 4.25 / 4.46 ms on V8 JS. These are warm parse times.

For the combined artifact the compiler took 345.52 s and Binaryen optimization took another 91.55 s. Wasm reading, module construction and initialization took 72.13 / 69.39 ms per round. Node process startup was outside the timer. The combined AST witness matched V8 on all 32,487 nodes, 169,802 enumerable fields and 15 regular expressions both before and after O4. The BigInt conversion abort body in the local compiler remained unexercised on this input.

## Port and measurements on the 4 December 2026 compiler

The port uses the unsigned index-key formatter owned by the current Prepared realm's Array resources. Every admitted Array family reserves it for `ArraySetLength`, and ordinary deletion checks only the target's own descriptor. A rejected deletion uses the existing length restoration and deferred writable update. Larger ranges continue through the ordered truncation algorithm. The source control for this measurement was commit `d893128abacc55b0ffdaec4c1401c516e7c1d8f8`.

Counters on the control's raw Wasm (SHA-256 `b7a15449d1b564d5fc622c0846d33218d0996caf4e10691eaeee019404b0b9f4`) agreed across three checked Acorn 8.16.0 self-parses. Each parse executed 39,307 array definitions, including 22,872 length definitions. All 6,424 writable shrinks removed exactly one index from the permissible range. Each of the two scans visited 13,548,984 table slots. The first saw 26,645 live entries, and the second deleted zero properties. The parser had already deleted the last own property before updating the length. The shared `parenR`/`braceR.updateContext` callback (Acorn line 2508) accounted for 4,950 of these shrinks and 12,601,592 slots per scan. These counters were collected separately from timings.

`tests/issue-7720-realm-array-single-index-shrink.test.ts` checks dense arrays, holes, the last unsigned index, non-index names, inherited getters, shortening Array.prototype itself, a replaced pop method, silent and throwing rejection, and deferred writability. Each witness runs against Node's result and a deliberately wrong result.

The instrumented candidate made 6,424 own deletion probes, entered neither scan and observed zero blocked shrinks. The uninstrumented control and candidate matched 23/23 corpus ASTs before and after O4. Both standalone builds have zero imports and zero abort bodies. One of 1,085 raw Wasm function bodies changed: array definition grew from 867 to 908 bytes. Raw module size grew from 5,398,031 to 5,398,072 bytes, and O4 grew from 5,293,445 to 5,293,486 bytes. The raw candidate SHA-256 is `7339a5d7fd0c1f862c706e3975a434a9df3da0ca3efdcfa8e65ba3d3e345ad72`. The O4 control and candidate SHA-256 hashes are `fa2b9e2cd98a3353379d182a761f560230cedc4f9c65458fc5fa0b8e8fcc48da` and `06711fa0e64dfc15060d749a6e0c5aa4f765030a980a80a78a6b2ad576af0281`.

Two opposite-order timing runs used pinned Acorn 8.16.0 and Node 25.9.0. Each run used one process per lane, 22 warmups and 20 balanced blocks of two parses per lane. Forward warm wall medians in milliseconds were 286.70 control, 249.90 candidate, 91.35 direct Wasm and 5.40 V8 JS. Reverse medians were 213.01, 191.62, 73.02 and 4.20 respectively. The median paired block change was −11.02% wall time (95% stratified bootstrap interval −11.90% to −9.41%, 37 of 40 blocks faster) and −11.04% thread CPU (−11.60% to −9.00%, 38 of 40 faster). The candidate's first parse took 750.98 / 815.86 ms, versus 868.11 / 932.77 ms for the control. Module load/compile, instantiation, first parse and process startup were timed separately from the warm parses.

The focused, array-pop and array-descriptor suites passed all 51 tests. All 15 byte comparisons on five fixtures matched for default JS-host, direct JS-host and direct standalone output.
