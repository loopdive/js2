---
id: 7786
title: "Skip held builtin identity scans for source constructors"
status: done
completed: 2026-12-25
created: 2026-12-04
updated: 2026-12-25
priority: high
feasibility: easy
horizon: s
sprint: current
goal: performance
parent: 7682
related: [7354, 7557, 7560, 7688]
assignee: "ttraenkler/codex"
---

# Source functions in Prepared dynamic construction

On the Acorn integration at `c4de9b62180b`, `startNode` and `startNodeAt` each compared the callee with eleven held builtin identities before constructing a source function. An instrumented self-parse of pinned Acorn 8.16.0 counted 253,506 such comparisons in the first function and 103,642 in the second.

## Implementation Plan

1. Reuse the realm matcher's source-closure ordinal in the existing accessor caller and the Prepared constructor path. The matcher distinguishes the source capture layout from builtin metadata, including forged metadata.
2. Keep the bound-function test first. When several builtin nonconstructors are held, skip their identity comparisons for a carrier with source-closure layout. Check its own `IsConstructor` bit before reading its prototype. All other carriers pay the layout check before the existing identity tests.
3. Exercise a getter that returns a changing constructor and an argument that replaces it. Compare the order of effects and the result with Node for an ordinary function, two builtin nonconstructors, an accessor function and a primitive.

## Validation

The seven source and test changes apply independently to public main. All 100 constructor, call and bound-function checks passed on `9c8134d10fb1`. The branch then advanced to `bf1b5f723991`, which changed flat-string entry points. All 57 tests across the constructor and two affected runtime suites passed again. The Acorn measurement uses the more complete compiler from integration commit `c4de9b62180b` to signed experiment `cf94f9415763`. Both sides there passed all 23 AST comparisons before and after O4. The default JS host, forced-direct JS host and direct standalone produced byte-identical output on 14 inputs each.

Separate instrumented O4 modules reported the same counts over three warm self-parses. Total strict-equality calls fell from 1,438,452 to 986,000. Intrinsic-selector calls fell from 1,044,501 to 592,049. Neither helper ran from the two node constructors on this input after the change. The raw module shrank by 2,409 bytes and O4 by 1,729 bytes.

Node 25.9.0 ran one process per lane, with 20 warmups and 48 interleaved blocks of two parses per lane in each order. The table gives warm medians and the paired change in wall time. The 95% intervals resample paired blocks 5,000 times.

| Starting order | Control | Candidate | Paired change (95% interval) | Faster blocks |
| --- | ---: | ---: | ---: | ---: |
| Forward | 114.39 ms | 110.62 ms | −3.26% (−3.74% to −2.62%) | 44/48 |
| Reverse | 117.07 ms | 111.97 ms | −4.43% (−5.54% to −3.01%) | 45/48 |

The SHA-256 digests of the uninstrumented O4 modules were `7128e0a1377e310bfd3858816f2984dba80cba6f91e14c563d47b2a530d5c417` for the control and `7db86ba8428a5ccdd2a5914a4ff5a3c2a24d35e145a67064d35d3c8c4896aa5e` for the candidate.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `b776be16f1` (2026-12-04); covered by `tests/issue-7688-prepared-construct-callees.test.ts`.
