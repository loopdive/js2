---
id: 9758
title: "Share Prepared IR walks for integer ranges and signed zeros"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 8891, 8963, 9277, 9459]
---

## Implementation Plan

Use the existing whole-body traversal in known-callers to collect numeric
storage, export visibility and initialization flags in number-places.
Decide eligibility after all functions have been seen. Reuse the ordered
writes collected by zero-signs and collect the reads there as well.
ProgramRanges should consume that information without another scan of
the bodies. Stop handing smaller ranges to readers when none need
updating. Preserve the cap for cycles, the worklist for growth and the
second analysis when the integer transformations change the IR.

Remove duplicate collectors. Require fewer full body walks and less code
in the analysis modules, identical emitted Acorn Wasm, and agreement with
the JavaScript engine when a recursive call passes negative zero through
a global and a floating-point buffer on both backends.

## Measurements

On the standalone Prepared benchmark driver with Acorn 8.16.0 and
Node 26.15.1, the program entered the IR optimizer once. Integer
rewriting and cleanup changed 47 of 500 functions between the two
range analyses. Each analysis made seven full walks via
forEachBodyInstruction before this change and three after it, for
7,000 to 3,000 function visits over the two runs. This counts the
setup walks of ProgramRanges only. Its propagation loop found no
readers to update after the first narrowing step on this input, so it
now checks once instead of six times in each analysis.

Three local pairs in fresh processes, alternating order. Time both
ProgramRanges constructors together in each compile. Wall medians
were 539.5 to 470.1 ms, with thread CPU medians of 533.0 to 464.7 ms.
Total compile times overlap. No claim of faster execution or a total
compile-time improvement. In a separate uninstrumented comparison the
1,843,555-byte raw modules matched byte for byte. O3 output also
matched at 1,602,437 bytes.

The ten focused number suites gave 196 passes and four IR shape
failures. The same four assertions fail on the clean parent, one
in #8891 and three in #8963. The extended #9277 suite passed on both
backends. No assertions were relaxed.
