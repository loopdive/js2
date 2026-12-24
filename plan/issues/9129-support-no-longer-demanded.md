---
id: 9129
title: "Prepared IR path: console.log(false) alone stops the compiler"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8726]
assignee: "ttraenkler/npm-corpus"
---

# Runtime support the optimizer made superfluous

`console.log(false);` as a whole program stops the compiler on main `a11cb508b` (2026-12-24):

```
PreparedIrProgramInvariantError: runtime support: invalid support schema or batch population
```

So does `console.log(typeof Error.foo === "x")`. The number formatter's support is added before the optimizer, for each
function that calls it. The optimizer folds the constant and removes the branch with the only call. The support stayed,
without an owner, and the check after the optimizer rejects support that nothing demands.

A RegExp literal in code that never runs has the same fault: `if (false) /b/.test("b");` stops with `native strings:
missing literal "lastIndex"`.

Since PR 8393 (main `5d16af8c3`) the optimizer also folds the test for radix 10, so `var s = new Number(255).toString(16);`
alone stops with `native number format requirements: missing or duplicate formatter provider`: every call left is the
support's own body, and the adapter for the default format, which the setup always bound, is no longer planned.

## Implementation Plan

- `src/ir/program/runtime-support.ts`: `demandedIrRuntimeSupport`, which came to main with PR 8393 for the formatter,
  also drops the RegExp table where no call takes a row of it.
- `src/ir/program/native-number-format-requirements.ts` and `numberFormatSetupAssociations`
  (`src/ir/program/formatter-support.ts`): the adapter's provider and binding belong to a program that calls it; without
  one its setup function has a setup-derived binding, as the other internal ones have.

Acceptance: `tests/issue-9129-support-no-longer-demanded.test.ts` prints what Node prints. A program that still formats a
number compiles to the same bytes.

## Result

As planned.
