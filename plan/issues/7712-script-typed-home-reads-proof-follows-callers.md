---
id: 7712
title: "Prepared path: the script typed-home reads proof follows hoisted callers"
status: ready
created: 2026-12-03
updated: 2026-12-03
priority: medium
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
task_type: implementation
area: ir
goal: ir-full-coverage
related: [7685, 7354, 7684]
---

# The typed home's reads proof, script form

A top-level `var` of type number or Boolean gets the typed home (an `f64` or `i32` global) only when no read can run
before its initializer (`scriptVarReadsFollowInitializer`, `src/ir/module-binding-script-var.ts`). A read inside a
hoisted function `f` counts as early when `f` is "callable before" the initializer, and `callableBefore` treats every
spelling of `f`'s name before the statement as a call, including one inside another hoisted function that nothing
calls early:

```js
function g() { return f(); }   // spells f, but g itself never runs before `x = 1`
function f() { return x; }
var x = 1;
g();
```

Here `x` gets the dynamic home although no read is early.

#7685 added the missing step for ES modules: a spelling inside a hoisted function that is itself not callable before
the statement runs no earlier than that function does (a cycle counts as callable). The step is limited to modules by
an explicit `ts.isExternalModule` test in `callableBefore`, because the same step in scripts changes script-form output.

## Measured

`npm run -s check:prepared-bytes` (the 804 proving programs of `tests/fixtures/prepared-proving-programs.json`), head
of #7685 with the step applied to every source kind, against `origin/main` d61e7403, 2026-12-03: 48 of 804 programs
change bytes (rows 634 to 763, in pairs), 756 are identical. With the step limited to modules: 804 of 804 identical.

Not measured yet: which test262 files those rows stand for, and whether any verdict changes.

## Implementation Plan

Measure first:

1. Remove the `ts.isExternalModule` test in `callableBefore`, run `check:prepared-bytes` on base and head, and list
   the changed rows with their programs (`provingPrograms[row]`).
2. For each changed program, name the `var` that moves from the dynamic to the typed home and confirm by hand that no
   read precedes its initializer.
3. Run the Prepared census (`scripts/ir-census/prepared-census.mts --harness real`) over the ES5 file list on base and
   head: no pass → not-pass, and record what moves to pass.
4. Run the script-var suites (`tests/issue-7354-*`, `tests/issue-7372-*`, `tests/issue-7106-*`) on base and head.

Then the change:

- Module: `src/ir/module-binding-script-var.ts`, `callableBefore` only. Delete the source-kind test and the sentence
  of its doc comment that explains it. Nothing else changes; no new helper.
- Reuses the chain walk #7685 added. Removes the one `is ES module` branch that is not a semantic difference.
- Coordinate with the lanes that type script values (#7687 dynamic into typed locals): a `var` that becomes typed
  changes which of their walls a program reaches.

Code-quality acceptance criterion: the diff is a deletion in one function plus tests; `callableBefore` has no
source-kind test afterwards.

## Acceptance

- The example above gets the typed home; a variant with `g()` before `var x = 1` keeps the dynamic one (tests).
- `check:prepared-bytes` differences are exactly the listed rows, each explained.
- No test262 pass → not-pass on the Prepared path; ordinary and gc bytes unchanged.
