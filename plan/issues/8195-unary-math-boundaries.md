---
id: 8195
title: "Evaluate exact unary Math boundaries on the Prepared path"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [8193, 7666]
assignee: "ttraenkler/codex"
---

# Exact unary Math results

The 329-file standalone Math selection left 37 failures after #8193.
Eleven files for hyperbolic functions, cbrt, expm1 and log1p exercise
only specified boundary results. Measure the actual change against
27f35009acf0 with the original harness.

## Implementation Plan

- Share the exact trigonometric input proof in src/ir/realm/realm-static-call.ts
  with other unary methods. Use signed numeric literals and pristine globals
  and keep the existing proof of method identity and argument evaluation.
- Evaluate only specified results without relying on host approximations.
  Leave unsupported interior values on the existing provider path.
- Compare signed zeros, infinities, domains, argument effects, shadowing and
  replaced methods with Node in tests/issue-7666-math-prepared.test.ts.
  Recheck the Math selection, including ES5 and ES2015.

## Verification

The 329-file original-harness selection improved from 292 to 303 passes.
All 37 previous failures were separately reproduced on 27f35009acf0.
Nine ES2015 files and two untagged files now pass with verified standalone
IR execution. All other verdicts were unchanged, including 76 passes and
seven failures in ES5. ES2015 passed 141 of 151 selected files. The 26
remaining failures comprise 21 compile errors and five runtime failures.
All 29 Math unit tests passed, including method replacement, a shadowed
Number constructor and preservation of signed zero.
