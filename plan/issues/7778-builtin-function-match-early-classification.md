---
id: 7778
title: "Skip builtin identity scans for ordinary values and source closures"
status: done
sprint: current
created: 2026-12-04
updated: 2026-12-04
completed: 2026-12-04
priority: high
task_type: implementation
area: runtime
goal: ir-full-coverage
related: [7354, 7684]
assignee: "ttraenkler/codex"
---

# Classify ordinary values before looking up builtin functions

## Problem

The standalone WasmGC runtime checked each builtin before returning the ordinal for a source closure or zero for an ordinary value. On the main-based Acorn 8.16.0 integration, this matcher occupied 11,743 of 26,679 CPU samples during warm self-parsing. Two instrumented parses each made 21,113,042 ordinary-value checks, 396,382 source-closure checks and 164,352 successful builtin checks. Acorn's module registers 128 builtins.

## Implementation Plan

In `buildBuiltinFunctionMatchDefinition`, test the existing closure root and metadata layouts first. An ordinary value returns zero. A source closure returns the existing source ordinal. Only a value with builtin metadata proceeds to the existing per-entry checks of type, metadata ID, realm, singleton and signature. Keep the existing initialization order and one copy of each classification rule. The change needs no new runtime state or catalog index.

## Verification

The two displaced-layout fixtures exercise mixed ordinary objects, null, source closures and authentic builtins. Two previously stale accessor expectations failed on the base in both layouts. The fixture injects a source getter without a source dispatcher, which traps. Its synthetic getter belongs to the control kernel, so calling it through the production kernel throws on the realm exception tag. The control kernel still invokes that getter and preserves the receiver on reentry. With these expectations corrected, all 38 tests pass against both the base matcher and the optimized matcher. The type checker and the source-size and function-size checks passed.

All 77 paired standalone required-IR Test262 files kept their verdicts. The 49 ES5-or-earlier files yielded 19 passes, 19 runtime failures and 11 compilation errors. The 28 later-edition files yielded 5 passes, 7 runtime failures and 16 compilation errors. All passes carried verified standalone IR execution evidence. Three direct-compiler fixtures produced byte-identical output in both standalone and JS-host modes.

## Acorn measurement on 2026-12-04

The two builds differ only in the matcher implementation on the same local integration of the main-based compiler at `53b8df2169fa` with the Acorn dependencies from PRs #7759, #7815 and #7762. Acorn 8.16.0 parses its own unmodified 230,975-byte ESM source. The driver checks its 422 top-level statements. A separate replay compares the full AST for all 23 inputs to the native JS oracle. Both IR modules have zero imports, retain the same 19 exact ASTs (including Acorn itself), and retain the same four failures.

Node 25.9.0, Binaryen -O4 with names preserved, 14 warmups per lane, 16 interleaved two-parse blocks per run. Each pair below gives the forward and reversed run in ms. Node hosts the test and instantiates the standalone module.

| Parser | Load or compile module | Initialize | Process and harness residual | First parse | Warm parse |
| --- | ---: | ---: | ---: | ---: | ---: |
| IR before | 12.44 / 11.99 | 37.69 / 35.21 | 25.23 / 22.48 | 1,744.19 / 1,717.05 | 950.77 / 942.39 |
| IR after | 12.16 / 12.02 | 34.35 / 34.37 | 23.12 / 22.51 | 1,434.89 / 1,412.39 | 545.60 / 544.92 |
| Old direct Wasm | 6.64 / 6.77 | 22.67 / 22.57 | 23.69 / 22.72 | 238.40 / 224.74 | 69.66 / 67.59 |
| Native JS on V8 | 2.16 / 2.15 | 0.05 / 0.05 | 23.85 / 23.06 | 16.32 / 16.56 | 3.87 / 3.75 |

Warm parse wall time changed by -42.21% (paired log-ratio, within-run block bootstrap 95% interval -42.42% to -41.99%). The optimized IR module grew from 6,421,663 to 6,422,178 bytes (+515); raw emission grew by 5 bytes. The separately recorded ahead-of-time compiler times were 309.61 s before and 361.59 s after, with different concurrent workloads. Binaryen optimization took a further 110.09 s and 111.22 s respectively.

A separate emitted-Wasm experiment also tried an indexed jump table for metadata-bearing candidates. It did not consistently outperform the two early tests across run orders. The source change uses those two tests and the existing per-entry validation.
