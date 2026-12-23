---
id: 8771
title: "Prepared path: a function declaration that returns a number or a string refuses the whole program"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: functions
goal: ir-full-coverage
sprint: Backlog
related: [7354, 8668]
# Not on main yet, so not in `related`: 8696 (a Math result is a number), found while correcting it.
---

# #8771 — `if (v < 0) return "neg"; return v * 2;` has no result contract

**Repaired on main by #8668** (`mixesKinds` in `src/ir/dynamic/source-dynamic-contracts.ts`), as planned below, before work on this
issue began. Checked 2026-12-23 on main 295ffe8b08: the six refused programs answer as Node does, called and uncalled. The rows
are in `tests/issue-8696-math-result-is-a-number.test.ts`. No work is left here.

## Problem

```js
function f(v) { if (v < 0) return "neg"; return v * 2; }
```

On main 6fa09e99ad (2026-12-23, `standalone`, the runner's options) the program is refused, even where nothing calls `f`:
`function f returns number | "neg", which has no Prepared result contract`. The same for a number or `false`, a number or a
bare `return;`, a string or `false`, and `v < 0 ? "neg" : v * 2`.

The same function works as a function expression, as a nested declaration, as a method of an object and of a class. As a
declaration it works where one returned value may be the dynamic one: `return v;`, `return null;`, or a body that can fall off its
end.

## Cause

`sourceDynamicResult` (`src/ir/dynamic/source-dynamic-contracts.ts`) gives an unannotated declaration a dynamic result where the
checker says `any`, the body can end without a return, or a returned value may be dynamic (`uncheckedResult`). It does not ask whether
the checker's type is one that a typed result can hold. A union of two primitive types is none, no other rule gives a contract,
and `propagatedResult` throws for the program.

## Implementation Plan

- `sourceDynamicResult` counts a result type that mixes primitive types like `any`: a union whose members are neither all
  number-like, nor all string-like, nor all boolean-like. Callers read the contract, so they get the dynamic value.
- An annotated declaration is not touched.
- Look at what else reaches the throw in `propagatedResult`, and say in its comment which types are left.

Tried 2026-12-23 on a copy of main with that question added: the six refused programs above answer as Node does, and the eight that
worked still do.

### Acceptance

- The programs above agree with Node, called and uncalled, also through a second function and in a `finally`.
- The rows about results in `tests/issue-8696-math-result-is-a-number.test.ts` keep passing.
- `scripts/prepared-byte-identity.mts`: no row that compiled before changes.
- Quality: the question stands in `sourceDynamicResult`, not at the place that throws.
