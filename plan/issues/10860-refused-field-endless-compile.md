---
id: 10860
title: "A class field that js2 refuses makes the compile run forever"
status: done
assignee: ttraenkler/npm
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: classes
goal: npm-library-support
sprint: current
related: [9021, 9530, 10839]
---

# A class field that js2 refuses makes the compile run forever

With `unsupportedCode: "throw"`, `class A { a = 1; r = /a{10001}/; } new A();` never finishes compiling. The row "a field"
of `tests/issue-9021-unsupported-code-throws.test.ts` shows it on main 1f04a92fd0.

`AbortBodies.lower` lowers a unit again after each refusal, whose owner then throws. Two parts let it repeat forever:

- The body of a class's fields that only direct calls run (#9530, `liftSealedBody`) lowered the initializers without
  asking whether one was refused, as the ordinary body does.
- It refused again, and the refusal was given to the function that the lowering makes for a unit without source. Each
  pass makes another such function, so each pass found an owner that was not refused yet.

## Implementation Plan

- `src/ir/control-flow/unsupported-throws.ts`: `valueOrThrow`, through which both bodies take the value of a field.
- `src/ir/control-flow/abort-bodies.ts`: a node that the lowering made owns no refusal; the next node around it does, or
  the unit's declaration.

Quality: the rule for fields stands once; no retry counter.

## Test Results

- "a field" passes in 1.7 s; before, it did not end within 80 s. A new row checks the second part alone.
