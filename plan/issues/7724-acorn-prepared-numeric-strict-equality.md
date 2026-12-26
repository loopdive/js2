---
id: 7724
title: "Specialize Prepared strict equality when an operand is a number box"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7684
depends_on: []
related: [7354, 7684]
assignee: "ttraenkler/codex"
---

# #7724 — Strict equality against a known number

## Problem

Acorn 8.16.0's `isNewLine` compares its parameter with four number literals. Prepared emits
four calls through generic carrier equality even though each constant comes from a number box.
In the isolated newline scanner profile, these calls account for 647 of 4,237 CPU self samples
under `nextLineBreak`.

## Implementation Plan

Use the existing SSA definition map in `dynamic-value-legalization.ts` to recover an f64 from
a box that uses the Number carrier. In `dynamic-comparisons.ts`, reuse the existing carrier-kind
guard and branch builders to compare the other operand with `f64.eq`. A non-Number carrier
answers false without coercion. Comparisons without an identified number box use the existing
generic equality intrinsic. The existing `withSense` helper handles `!==`.

Keep the specialization in the shared comparison builder. Reuse the runtime's number test and
unbox bindings without adding an ABI, runtime helper, or independent kind dispatch. Preserve
left-to-right operand evaluation, NaN and signed-zero behavior, and the complete fallback.

## Result

On Apple arm64 with Node 22.23.2, the unmodified `nextLineBreak` and `isNewLine` from the pinned
Acorn 8.16.0 ESM scan every code unit of the same upstream file. Baseline and candidate use the
same Required Prepared Standalone WasmGC options. Both modules have zero imports, no abort
bodies, and the same line-count and offset checksum as V8 JS. The warm raw-emission median
improved from 41.82 ms to 36.23 ms across 17 interleaved pairs, all faster. In the emitted
`isNewLine`, four generic strict-equality calls became four guarded `f64.eq` instructions.

The three focused Prepared suites passed 57 tests. They cover strict and loose equality and
relational comparisons, including a mixed-operand test with a coercion method that throws.

Using the repository's O4 optimizer, the warm median improved from 33.30 ms to 23.88 ms
across a separate 17 interleaved pairs, all faster. Binaryen omitted its unsupported
`flatten` pass for both binaries. The optimized candidate grew by 126 bytes. This is a
scanner measurement. Full Acorn self-parse remains a separate integration check.

The exact Test262 replay used all 22 original `S11.9.4_*` strict-equality files, their
original harness, and the runner's required variants. Baseline and candidate each passed
18 files and hit the same four compile refusals for direct eval or undeclared script names.

## Adversarial review

Passed after sharing the numeric comparison emitter with loose equality and adding a
legalization-shape assertion for the guarded and direct numeric routes. The reviewer
confirmed that the Number guard covers both physical number representations before
unboxing and that the payload continues to dominate its use.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `7a1d8cd663` (2026-12-03).
