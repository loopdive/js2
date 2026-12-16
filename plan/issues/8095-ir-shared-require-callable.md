---
id: 8095
title: "IR legalization: one shared IsCallable-or-TypeError helper instead of ~10 inline copies"
status: ready
assignee:
created: 2026-12-16
updated: 2026-12-16
priority: low
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: backlog
related: [8091]
---

# #8095 — a shared `requireCallable` for the dynamic-value legalization

## Problem

Found in the adversarial review of #8091. The pattern "`b.holds(instr, value, ["function"])`, then a branch whose
else-arm is `typeErrorAnswer(b, instr, <message>, r)`" is written inline about ten times under `src/ir/program/`
(counted 2026-12-16 on the #8091 branch over f3f39486, `grep -rn 'holds([^)]*\["function"\])' src/ir/program/`: 11 hits,
most of them this shape):

- `dynamic-promise.ts`: the constructor's executor check, `handlerOf`;
- `dynamic-promise-capability.ts`: `constructedCapability`'s `callable`;
- `dynamic-promise-statics.ts`: the combinators' `promiseResolve` check;
- `dynamic-collections.ts`: the callback and the adder checks;
- `dynamic-array-callback.ts`: the callback check;
- `dynamic-function-operations.ts`: the IsCallable checks of `instanceof` and construction;
- `dynamic-string-replace.ts`: the functional replacement.

## Implementation Plan

- Add one helper next to `typeErrorAnswer` in `src/ir/program/dynamic-realm-calls.ts`:
  `requireCallable(b, instr, value, message, then: Arm): Arm` (the TypeError arm where `value` is not callable).
- Replace the inline copies whose else-arm is exactly the TypeError; leave the ones whose else-arm does other work
  (`handlerOf`'s `undefined`, the replacement's template path).
- Acceptance: no change in emitted code (the WAT of the affected tests is byte-identical), the affected tests pass,
  and no inline `holds(…, ["function"])` + `typeErrorAnswer` pair remains under `src/ir/program/`.
