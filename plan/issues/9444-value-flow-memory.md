---
id: 9444
title: "Prepared path: the value-flow analysis holds one function's types and definitions at a time"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8538
related: [9290, 7354]
---

# The value-flow analysis on large programs

A bundle of 78,000 lines (a WebTransport server) needs more than 13 GB to compile, with issue 9290 merged. At the highest
point of the live heap, 7.0 GB after 14 minutes, `analyzePreparedValues` held 2.3 GB.

## Implementation Plan

Sampled live heap on 2026-12-25 (main e2e8a41cca with 9290 merged), largest first:

- An array per graph node for its outgoing edges, 730 MB. Pushing onto an empty array reserves room for 17 entries, and
  most nodes have one edge.
- The types and the definitions of all functions at once, about 650 MB. Only the graph spans the program.
- An own object for each fact, though most say only "this kind", 250 MB.

| Module | Change |
| --- | --- |
| `prepared-value-flow.ts` | an edge links to the node's next edge; one shared fact per kind; `mapPreparedValues` gives the caller one function's values at a time and drops them |
| `dynamic-value-chains.ts` | rewrites a function in that callback |
| `prepared-call-effects.ts` | the first use of a value makes an array of one |

Acceptance: equal module bytes; less live heap in this step; no longer compile time. Code quality: the direct-call lookup
exists once instead of once per function, and no cache or lifetime switch is added.

## Result

2026-12-25, Node 22, 4 cores, the same bundle sampled every 62 s, live heap after a forced collection:

| | Before | After |
| --- | --: | --: |
| Highest live heap in the middle end | 7,015 MB, in this analysis | 6,131 MB, in `narrowIntegers` |
| Held by this analysis at that point | 2,323 MB | only its result |
| `narrowIntegers` reached after | 998 s | 934 s |

Other work ran beside both runs, so the times only show that nothing got much slower. lodash (17,000 lines) took 121 s
before and 118 s after, run side by side, with equal module bytes. The 805 proving programs are byte-identical.

Next in line: earlier versions of the program that stay reachable through the middle end (over 2 GB on this bundle), and
the ranges of all functions in `narrowIntegers` (0.9 GB).

`tests/prepared-tag-paths.test.ts`, `tests/prepared-call-effects.test.ts` and `tests/issue-8036-prepared-truth.test.ts` cover
the analysis.
