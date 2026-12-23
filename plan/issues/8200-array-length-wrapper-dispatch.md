---
id: 8200
title: "Dispatch array length conversions on direct assignments and primitive wrappers"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8199, 7561]
assignee: "ttraenkler/codex"
---

# Direct ArraySetLength conversions

Three verified ES5 tests still trapped on the #8199 branch. Direct length
assignment can invoke user code without defining a getter or setter.
Builtin calls on Boolean, Number and String wrappers also reached an
unimplemented algorithm after lookup.

## Implementation Plan

- Request source method dispatch for potential length stores in array
  programs with source closures. Include computed keys.
- Use the existing thisXValue checks for the original valueOf functions
  only. Resolve the method again after the first conversion.
- Test wrapper-only programs, replacement and deletion, computed keys,
  invalid lengths and the original ES5 and ES2015 failures.

## Verification

On 2026-12-20 the verified standalone IR replay on 73fe8366cc46e
with the #8285 changes passed 127/128 versus 124/128 before this
follow-up. All 128 reached the test. The additional passes are
S15.4.5.2_A3_T2 and S15.4.5.1_A1.3_T1/T2. The ES2015
define-own-prop-length-coercion-order case still aborts at the
Reflect.defineProperty rejection boundary. Five focused unit tests
and typecheck passed. This is a targeted replay, not an edition score.
