---
id: 9255
title: "Prepared IR path: typeof of a value that starts as one of two kinds stops its function"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: typeof, conditional expression
goal: ir-full-coverage
sprint: current
related: [1058, 5092, 7104, 7354, 9232]
assignee: "ttraenkler/typescript-compile"
---
# #9255 — `typeof` of a value that starts as one of two kinds

## Problem

```js
const value = flag ? "in" : 1;
return typeof value;
```

On the Prepared path, this stops the function: `dynamic operation tag.test of tag 5 has no Prepared intrinsic`
(main `360a414d6`, 2026-12-25). `typeof` had an arm of its own for a conditional of two kinds (#5092): it asked for the
first kind and took the second for granted. The Prepared path answers that question only for numbers, `null` and
`undefined`. The arm also followed a `let` to its first value, so a third kind stored later gave a
wrong answer with `ir: true`: `let s = f ? 1 : "in"; if (f > 1) s = true; return typeof s` said "string".

## Implementation Plan

`src/ir/from-ast.ts`: remove the arm (`exactDynamicPrimitiveTypeofFamilies`, `lowerExactDynamicPrimitiveTypeof`). A
dynamic value has one way to answer `typeof`, `emitDynTypeof` (#7104), which came later and asks for every kind.

Acceptance: the test gives Node's kinds; no program of the byte-identity corpus changes; the tests of #5092 stay
green. Code quality: 64 lines go, nothing is added.

## Result

- `tests/issue-9255-typeof-of-a-conditional.test.ts`: eight functions, four inputs each, same as Node; fails on main.
- 805 of 805 programs of `scripts/prepared-byte-identity.mts` are the same as on main `360a414d6`.
- `tests/issue-5092-ir-mixed-primitive-conditional.test.ts` passes. One of the two tests of
  `tests/issue-7104-dynamic-undefined-return.test.ts` fails, on main too.
- The `let` above answers "boolean" with `ir: true` ("string" on main).
