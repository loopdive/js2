---
id: 8193
title: "Fold exact trigonometric special values on the standalone Prepared path"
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
related: [7666, 7895]
assignee: "ttraenkler/codex"
---

# Exact inputs to sin, cos and tan

At 0427c2b7c90b the ES5 run rejects all 14 files in the three Math
directories. Twelve have direct inputs for which the specification gives
an exact result. The remaining two read mutable variables.

## Implementation Plan

- After the realm method proof and argument evaluation, recognize numeric
  zero and unshadowed nonfinite inputs in realm-static-call.ts.
- Keep the original converted zero for sin and tan. Return one for cos
  at either zero and NaN for nonfinite or missing inputs.
- Leave the provider requirement for unknown and other finite inputs intact.

## Acceptance Criteria

- Check both signs of zero, extra argument effects, shadowing and replacement
  against Node or the existing refusal boundary.
- Run the ES5 selection through the standalone IR runner and verify IR execution.

## Live Math calls

The five replacement tests on 7e8a91258bce expected compile refusal even
though the compiler accepts these programs. Calling the original log before
replacement traps because the runtime identity dispatch has no log entry.
Share fixed arity numeric argument conversion with pow and dispatch by the
actual function identity. Compare the calls before and after replacement
in a fresh Node realm, including detached calls and extra argument effects.

## Verification

Typecheck and all 25 Math tests passed, including the original logarithm
followed by its replacement and a detached call with observable conversion.
On 0427c2b7c90b the special-input change alone added 12 verified ES5 passes
in 329 Math cases without losing a previous pass. The two cosine tests with
mutable variable inputs remain outside this proof.
