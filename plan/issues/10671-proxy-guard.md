---
id: 10671
title: Keep the proxy link walk out of the optimized tag test
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: backend
goal: performance
related: [10556, 10584, 10640]
assignee: ttraenkler/codex-astra-proxy-guard
---

## Implementation Plan

A realm with mutable prototype links emits a small tag test and a separate
walk. The full inliner folds the walk back into its only caller. The test
then saves registers on entry even before any prototype has been linked.
The existing proxy test covers the shape before optimization only.

- In src/optimize.ts, keep the already separate proxy-walk helper out of
  full inlining. Share the existing option expansion. Leave the live flag
  read at each test and keep the walk available after a prototype change.
- In tests/issue-10556-proxy-fast.test.ts exercise the optimized program
  with a proxy, a new link and revocation. Verify that the walk survives
  in both memory models. Reuse the compiled bytes from the number helper.
- Compare unmodified Lodash, React and Zod programs on the parent and the
  change. Build all three targets from one prepared program per variant.
  Check all answers, the generated code, warm and first-call timings and
  executable sizes. Require a reproducible native gain with no consistent
  slowdown on the other targets.

## Verification

The optimized proxy program lost the walk as a separate function before
this change. Both optimized memory models now retain it and return 1211,
including the inherited read after linking and the throw after revocation.
Each variant builds all three targets together from one prepared program.
All 78 tests in six related files passed. Both calls in each of 240 fresh processes matched.

Median milliseconds for the second call in ten alternating rounds on arm64,
with the parent first in each cell. The native programs are larger. The small check
can now be inlined more widely.

| Program | Native | Linear | WasmGC | Native size |
| --- | ---: | ---: | ---: | ---: |
| Lodash | 614.5 → 581.5 | 639.5 → 620 | 1165.5 → 1147 | +3.21% |
| React | 531 → 486 | 644.5 → 609.5 | 958.5 → 938.5 | +4.40% |
| Zod | 729 → 680.5 | 872 → 824 | 1397.5 → 1391 | +4.13% |

The change won 30 of 30 native pairs, 29 of 30 linear pairs and 22 of 30
GC pairs. Zod on GC was split evenly. Linear grew by 26 bytes and GC by
25 bytes per module. Time through the first answer improved in 29 of 30
native pairs.
