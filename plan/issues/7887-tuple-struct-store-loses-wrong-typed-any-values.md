---
id: 7887
title: "A tuple struct silently coerces a wrong-typed `as any` element, and truncates a longer `as any` array, when it stores them"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: ir-full-coverage
sprint: current
depends_on: []
# 2026-12-06: needs #7862 (PR #7908) on main first; the symbols cited below land with it. Promote to depends_on then.
related: [7862, 7871, 7877]
---

# #7887 — Wrong-typed `as any` values lose data when stored into a tuple struct

## Problem

Found by the round-6 review of PR #7908 (#7862), Low 1. The loss is in the store, which is the same on main. #7862 only
makes it visible through `JSON.stringify`, which main refused for tuples:

| value | `JSON.stringify` on #7862 | Node |
|---|---|---|
| `[null as any, 1]` as `[boolean, number]` | `[false,1]` | `[null,1]` |
| `[true as any, 1]` as `[number, number]` | `[1,1]` | `[true,1]` |
| `["x" as any, 1]` as `[number, number]` | `[null,1]` | `["x",1]` |
| `[{a:1} as any, 1]` as `[string, number]` | `[null,1]` | `[{"a":1},1]` |
| `[1,2,3] as any` as `[number, number]` | `[1,2]` | `[1,2,3]` |

On main, `t[0]` already reads `false` for the first row, and `t.length` reads `2` for the last one. The `__tuple_N` struct
has one typed field per static element, so an `any` value that does not match the field's type is coerced (or
nulled), and extra elements are dropped.

TypeScript accepts every row, because `as any` turns its check off. The program is still valid JavaScript, so the
values it observes must be the ones it stored.

## Implementation Plan

Measure first, on current main:

1. A test `tests/issue-7887.test.ts` with the five rows above, each read three ways: `t[0]`, `t.length` and
   `JSON.stringify(t)`. Run it on standalone and gc, and record which rows differ from Node.
2. Find the store sites, where an `any` / externref value is narrowed into a tuple struct field:
   - the coercion into the field type, `coerceType` in `src/codegen/type-coercion.ts`, called from the tuple literal
     and assignment paths;
   - the `as`-cast of an `any` array to a tuple type (the last row).

Fix, the smallest that keeps the representation:

- When the source value is `any` / externref and the struct field is a primitive or a narrower ref, check it at the
  store. Where it does not fit, either keep the tuple in its generic array form for this value (the struct is not
  chosen), or trap with a `TypeError`.
- Choosing that per site is the #7871 shape-check family's job: reuse its single predicate, `tupleStructFields`. It is in
  `src/codegen/expressions/spread-arguments-call.ts` on main and moves to `src/codegen/array/tuple-array-carrier.ts` with
  PR #7908. Do not add a seventh hand-written shape check.

Constraints:

- Standalone only (JS-host output stays byte-identical). Statically well-typed stores must stay unchecked, so their
  output does not change.

## Acceptance criteria

- Every row of step 1 matches Node on standalone, or the program throws a `TypeError` at the store, as the plan
  decides.
- The byte-diff on the sample corpus changes only files with an `as any` store into a tuple.
