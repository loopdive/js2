---
id: 7801
title: "Search the original string for a proved RegExp line-terminator range"
status: done
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7352, 7699, 7795, 7800]
sprint: current
---

# Search the original string for a proved RegExp line-terminator range

Acorn's semicolon and context checks construct a string view and run the general RegExp matcher to decide whether a source range has a line terminator.

## Implementation plan

- Select the nested RegExp test and String slice through one source plan. Preserve the resolved outer method and use the original argument and call on a miss.
- Search the existing native string storage after authenticating the live matcher, standard methods, ordinary bounds and side-effect-free lastIndex. Reuse the string layout, descriptor and instruction helpers.
- Test range and storage offsets, all four line terminators, replaced methods, getters and stateful matching. Inspect emitted Wasm and measure unchanged Acorn, Deno and V8.

## Verification

- Unchanged Acorn 8.16.0 self-parse with resident input fell from 54.11 to 53.26 ms and from 54.15 to 53.59 ms. Paired elapsed reductions were 1.39% and 1.11% across 120 blocks per order. Native V8 took 3.28 and 3.20 ms. Four comparisons with one build per process saved 0.51–1.76% by median elapsed time.
- Deno Core improved by 2.45% in forward order and slowed by 0.51% in reverse order. Raw and O4 matched 23 exact Acorn AST cases and Deno. O4 matched all 41,889 Acorn token labels and spans plus EOF.
- The counted build took the scan on all 4,298 Acorn attempts, including 2,924 empty ranges, and all 931 Deno attempts. All 42 compatibility artifact pairs matched byte for byte. The focused range and exec tests, type, boundary and size checks, and adversarial source review passed.
