---
id: 10672
title: Dispatch authenticated builtin calls directly to the matched algorithm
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
related: [3518, 7354, 8686]
assignee: ttraenkler/codex-astra-builtin-calls
---

## Implementation Plan

A builtin call through a vector tests the callee against the realm's
singleton, selects the matching ordinal, reloads the code reference and
enters a wrapper that performs the same test. In a pair of Lodash calls,
1.44 million invocations took the same accessor path.

- In buildBuiltinFunctionCallDefinition in builtin-function-bodies.ts,
  call the algorithm of each matched entry directly. Preserve the ordinal
  test, rejection path and the guard on independently called wrappers.
  Drop the unused lifted type index from native-builtin-functions.ts.
- In issue-3518-native-builtin-functions.test.ts check the relationship
  between the match, selected algorithms and independent wrapper guards.
  Exercise getters, setters, exceptions and both memory models.
- Build all targets together from one prepared program per variant.
  Compare Lodash, React and Zod in rotating order with identical answers.
  Check first and second calls and sizes. Require repeatable native gains
  without a consistent penalty in either memory model.

## Verification

The new dispatch test detected the indirect call on the parent. Three
existing invocation checks also failed on an isolated copy of the parent.
The completion query already detects mutations of completed functions.
Check that boundary and sealing with distinct fixtures, since a rejected
query invalidates the ledger. All 42 invocation tests then passed with
the unmodified compiler. The complete targeted run passed 183 tests in ten
files, along with type checking.

In a four-round screen the direct call improved all twelve native pairs.
The confirmation run kept argument list allocation unchanged.
A separate ten-round check on arm64 used eight fresh processes per round
and program, alternating the order. Both calls in all 240 processes
returned the reference answer. Median milliseconds on the second call,
with the parent first in each cell.

| Package | Native | Linear | WasmGC |
| --- | ---: | ---: | ---: |
| Lodash | 611 → 593 | 662.5 → 653 | 1213 → 1203.5 |
| React | 510.5 → 503 | 644 → 640.5 | 982.5 → 979.5 |
| Zod | 721.5 → 691.5 | 874 → 848.5 | 1445.5 → 1447.5 |

Native was faster in 28 of 30 pairs and Linear in 25. WasmGC had no
consistent difference. Native executables shrank by 132,704 to 149,328
bytes. On Zod the GC module grew by 2,469 bytes. The paired median for
the first request including startup improved on all three native builds.
