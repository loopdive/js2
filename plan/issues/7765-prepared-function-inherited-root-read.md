---
id: 7765
title: "Read live Object.prototype methods through function values"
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
depends_on: [7574]
related: [7350, 7557]
---

# Function values inheriting root methods

On main at `21f42b09924`, a script that compares a source function's
`valueOf` with `Object.prototype.valueOf` refuses during Prepared legalization
even when the program obtains the root and its method. The same guard rejects
a function with its own shadow and a nearer accessor.

## Implementation Plan

Use the realm catalog to select the held root keys that Function.prototype
initially lacks. For these names the function arm can perform its existing
ordinary Get, which reads current descriptors and supplies the original
receiver. Keep the existing guard for unheld properties of Function.prototype.
The admitted function arm requests the root intrinsic. The existing realm
planner then provisions the method named by Get, including when a source
reference to Object was folded. Other receivers retain their existing demands.

## Verification

Run `tests/issue-7765.test.ts` against a fresh Node realm. The regression
checks method identity, invocation, an own shadow, deletion and an intervening
getter. A second case checks a folded Object reference and a third exercises the guard for an unheld Function constructor.
In independent import-free Wasm runs on 3 December, the baseline refused the
read, shadow and accessor probes. All three execute successfully on the branch.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7803 (`27fea2f2bb`, 2026-12-06).
