---
id: 10325
title: Keep packed function readings across call effect annotations
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9857, 9868, 9927, 9931]
---

## Problem

The jsdom 30.0.1 package-entry compilation reached the 900 s limit on
f3127f1d7a5fb7. Sampling on 28 December 2026 on Node 25.9.0 traced
repeated packing to the union validation after describeCalls. The same
pattern appeared in a local experiment on 052a1eb43dbc with the kind
storage and accessor prototypes. In two consecutive windows GC took
65.7% and 67.8% of samples. Reading the packed functions under union
validation took another 20% and 31% of samples. This is diagnostic
evidence, not a projected speedup.

## Implementation Plan

Use onPacked and recastInstruction in src/ir/passes/describe-calls.ts
for existing call rows. Reuse callEffectsIn and the closed-operation
rule, including within nested buffers. Keep the union checks themselves
intact. Remove the parallel recursive tree rewrite. Reuse the column
walker, preserve identity of unchanged functions and avoid adding new
cache keys or a second call-effects implementation.

Compare annotations, flags, row identity, results on old and new function
objects and behavior for suspended and unknown calls. Run targeted
tests and the prepared byte controls. Compare the cost of annotating
and validating the same captured IR functions with the base commit.

## Evidence from 28 December 2026

On 052a1eb43dbc I deserialized the same helper functions for both
implementations. I timed describeCalls plus the tagged-union pass,
alternating order for ten pairs after two warmup pairs. Three separate
pairs measured incremental heap plus ArrayBuffers with two forced
collections per sample. Both the original functions and their prior
readings were retained for that comparison.

| Captured helpers | Changed functions keeping their columns | Extra live MB | Median ms with readings | Median ms without readings |
| --- | ---: | ---: | ---: | ---: |
| jsdom, 147 functions | 0 → 50 of 50 | 0.96 → 0.25 | 39.20 → 33.17 | 32.99 → 35.57 |
| Stylelint, 275 functions | 0 → 82 of 82 | 5.60 → 0.86 | 372.89 → 319.96 | 323.62 → 348.63 |

The digests of the functions, flags and union diagnostics matched in
every pair, including 851 and 905 annotated calls respectively. Under
varying machine load the candidate won eight and six of ten pairs
with existing readings. When starting from just the object tree it
first packs the original and then rebuilds the edited objects. It won
only four pairs on each input in that control.

On de20a6bef8b813 I counted existing readings inside onPacked in the
standalone dynamic npm compiler. All 110 lodash-es functions and all
417 marked functions reaching the pass already had their columns,
including the 52 and 128 that changed. Both emitted O4 modules matched
their uninstrumented main controls. The measurements concern an
intermediate compiler step. The full jsdom package-entry timeout is
still open.

All 805 Prepared comparisons against de20a6bef8b813 matched, with
781 identical binary hashes, 23 unchanged refusals and one unchanged
throw. Both builds used Node 25.9.0.
