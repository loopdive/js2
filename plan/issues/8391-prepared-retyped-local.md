---
id: 8391
title: "Prepared: a local created with a primitive and later stored another type widens instead of aborting"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: ir-full-coverage
related: [7337, 7687, 8049]
---

# A local's storage also joins stores of another known type

External report: https://github.com/loopdive/js2/issues/7077, whose re-check was deferred to the IR path.

## Problem (measured 2026-12-22, main 00ff8cef27)

The reported programs print `one`, `0ab`, `one` on the ordinary pipeline since #7337. On the Prepared path the
module-level bindings work, and the function-level one aborts its function at run time:

    function f() { let y = 1; y = "one"; return y; }
    // ir/from-ast: assignment to "y" (f64) got string in f

`source-dynamic-locals.ts` (#7687, #8049) widens a local for a later store of the dynamic value only; a typed store
of another type was left refused. Of 14 one-function probes, 2 returned node's answer.

## Implementation Plan

- `src/ir/dynamic/source-dynamic-locals.ts`: one more fact per local, `retyped`, next to `slotlessRewritten`. No new
  resolver hook: from-ast already asks `localNeedsDynamicCarrier`.
- `src/ir/modules/heterogeneous-module-bindings.ts`: `storesAnotherTypeThanPrimitive`, beside `assignmentWidens`,
  over the same tag set and `identifierWriteTag`. A value of unknown type is no evidence here, because the locals'
  fixpoint answers it.
- Code quality: no second write enumeration and no second type classifier.

## Acceptance Criteria

- [x] The function of the report, `+=`, Boolean, object, branch, copy and loop stores agree with node, without an
      abort body; `typeof` of the call's result is `"string"`.
- [x] A local whose stores all keep its first type stays in its typed slot.

## Result

13 of the 14 probes return node's answer. Regression test: `tests/issue-8391-prepared-retyped-local.test.ts`. The 805 programs of
`check:prepared-bytes` compile to identical bytes. The 94 files of the 7354, 7363, 7372, 7831 and 8135 suites fail the
same 65 tests as main 00ff8cef27.

## Not covered

- A nested function declaration that writes a local of its parent (`let a = 1; function w() { a = 2; } w();`) is
  refused with `assignment to undeclared identifier`, whatever the type stored. Same on main.
- `typeof f()` on the ordinary pipeline folds to `"number"` for the report's `f` (`typeofFold`,
  `src/codegen/typeof-delete.ts`). That emitter is frozen, so it is recorded here, not changed.
- Without `skipSemanticDiagnostics`, a single-file `.js` compile rejects the report's program with TS2322
  (`HARD_TS_DIAG_CODES`, #1927), which is the existing policy.
