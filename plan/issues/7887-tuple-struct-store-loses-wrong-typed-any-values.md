---
id: 7887
title: "A tuple struct silently coerces a wrong-typed `as any` element, and truncates a longer `as any` array, when it stores them"
status: blocked
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: ir-full-coverage
sprint: current
depends_on: [7862]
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
- Choosing that per site is the #7871 shape-check family's job: reuse its single predicate, `tupleStructFields` in
  `src/codegen/array/tuple-array-carrier.ts`. Do not add a seventh hand-written shape check.

Constraints:

- Standalone only (JS-host output stays byte-identical). Statically well-typed stores must stay unchecked, so their
  output does not change.

## Acceptance criteria

- Every row of step 1 matches Node on standalone, or the program throws a `TypeError` at the store, as the plan
  decides.
- The byte-diff on the sample corpus changes only files with an `as any` store into a tuple.

## Status: blocked on the IR tuple representation (lead decision, 2026-12-06)

**Measured on main `3208f6d9`, step 1.** Each row is read inside Wasm: `JSON.stringify(t)`, `String(t[0])` and
`t.length`. Standalone and gc behave alike:

| Value | Declared | Wrong reads | What the program sees |
|---|---|---|---|
| `[null as any, 1]` | `[boolean, number]` | JSON, `t[0]` | `false` |
| `[true as any, 1]` | `[number, number]` | JSON, `t[0]` | `1` |
| `["x" as any, 1]` | `[number, number]` | JSON, `t[0]` | `null` / `NaN` |
| `[undefined as any, 1]` | `[number, number]` | `t[0]` | `NaN` (JSON happens to match) |
| `[1, 2, 3] as any` | `[number, number]` | JSON, `length` | `[1,2]`, length 2 |
| `[{ a: 1 } as any, 1]` | `[string, number]` | all | traps: "dereferencing a null pointer" |
| `[1, "a"]` (control) | `[number, string]` | none | correct |

**Where it happens.** The value is lost at the store: `compileTupleLiteral` in `src/codegen/literals.ts`, and the
coercion into the field type in `src/codegen/type-coercion.ts`. Both are legacy direct-AST code. The representation is
chosen per type: every value of a declared `[boolean, number]`, including parameters and returns, is the closed
`__tuple_N` struct with one typed field per element.

**Options considered:**
- **(a) Check at the store, standalone only:** throw a `TypeError` when an `any` element does not fit its field, or
  when an `as any` array has the wrong length. Rejected:
  - it puts a semantic change into the frozen direct-AST path;
  - it makes valid JavaScript throw, which swaps one non-conformance for another.
- **(b) Representation:** a tuple type that receives an `any` element, or an `as any` cast, gets an open array carrier
  instead of the closed struct. This is the correct semantics. Because the representation is per type, it is a
  program-wide type decision, and it belongs to the IR's own representation choice (the 2026-11-15 rule), not to a
  legacy patch.
- **(c) Park until the IR owns it.** Chosen.

**Owner: the IR tuple representation.** The IR picks an open array carrier for tuple types that receive `any` elements
or `as any` casts, and keeps the closed struct only for tuple types whose every store is statically well typed. When
that lands, the rows above are its acceptance tests; the null-deref trap must become a correct read.

