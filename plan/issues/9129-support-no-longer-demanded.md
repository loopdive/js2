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

## Implementation Plan

- `src/ir/program/runtime-support.ts`: `stillDemandedIrRuntimeSupport` recounts the owners after the optimizer and drops the
  formatter's batch where none is left, the RegExp table where no call takes a row of it, and the support as a whole
  where neither is left.
- `src/ir/prepared-program/program-prepare-ir.ts` calls it in place of the inline recount.

Acceptance: `tests/issue-9129-support-no-longer-demanded.test.ts` prints what Node prints. A program that still formats a
number compiles to the same bytes.

## Result

As planned.
