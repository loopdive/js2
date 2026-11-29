---
id: 7675
title: "Native core helpers sit on the positional fallback instead of an owned registry (1,543 helpers)"
status: ready
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: low
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
depends_on: []
related: [7566]
---

# #7675 — 1,543 unowned native-core helpers

## Problem
The compiler-support ABI test (`tests/issue-3520-compiler-support-abi.test.ts`) found 1,543 native-core helpers (`__proxy_*`, `__any_box`, `__carrier_bag`, `__error_*`, `__extern_*`, `__str_*`, …) that are resolved through the positional fallback rather than an owned registry entry. Today this is only a sentence in `plan/issues/7566-correct-math-library.md`; the test's title and comment still describe the old state. Found by the #7566 slice-1 review (2026-11-28).

## Acceptance
- Measure the list on current main and group it by owner module.
- Each group gets an owner entry (as the math library did with `MATH_LIBRARY`), or a written reason why the fallback is correct for it.
- The ABI test's title and comment describe what it actually checks.
