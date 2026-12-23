---
id: 8788
title: "Prepared path: an indexOf result stored into a number refuses a module without function values"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: strings
goal: ir-full-coverage
sprint: Backlog
related: [7354, 8056]
# Not on main yet, so not in `related`: 8787 (a hash loop), found with it, and 8624 (string methods without a check per call).
---

# #8788 — `let at = 0; at = s.indexOf(",");`

## Problem

```js
export function run(n) {
  const s = "a,b,c";
  let at = 0;
  at = s.indexOf(",");
  return at;
}
```

On main 295ffe8b08 (2026-12-23) `standalone` refuses the module: `physical setup cannot be materialized (11 gaps): intrinsic
callable js.closure.call:0 needs runtime function materialization; intrinsic callable js.closure.call:1 needs …`. The same for
`while ((at = s.indexOf(",", at + 1)) >= 0) m++`, `const at = s.indexOf(",")`, `s.indexOf("a") - 0` and `at = s.charCodeAt(1)`.

The same bodies in a script with the runner's options work, all eleven that were tried. A script brings function values
with it; a module of plain functions has none.

## Cause

Two callables have no body in such a program:

- `js.closure.call:1` (`:2` for two arguments) is asked for by the function itself: `s.indexOf` is read as a member of the string
  and called as a function value.
- `js.closure.call:0` is asked for by the conversion of an object to a primitive value (`src/ir/program/ordinary-to-primitive.ts`),
  which calls `valueOf` and `toString`. The dynamic result of `indexOf` pulls it in, though it is never an object.

Both are the dispatcher for calls through a value, and it is only materialized where the program has function values
(`src/ir/program/program-physical-plan.ts`). #8056 gave built-ins that are read as members rungs of their own, so that they need
no dispatcher; these two requests are what it left over.

## Implementation Plan

- First measure on a main with #8624. It calls string methods directly where the prototype is unchanged, so
  `js.closure.call:1` disappears and the result is a number, which leaves nothing to convert. By its branch the `while` form
  works, the first form does not yet. Whatever remains there is this issue.
- `js.closure.call:0` in the conversion: where the program has no function value, a `valueOf` or `toString` found on an object can
  only be a built-in, and the rungs of #8056 call those (`builtinOnly`). The conversion asks for the dispatcher only where it can meet
  something else. The answer comes from the same fact the planner uses, not from a second scan.
- `js.closure.call:1` in the function: the same rungs for a method of a string, if #8624 does not cover the form.

Not tried yet.

### Acceptance

- The five forms agree with Node as a module and as a script, also `lastIndexOf`, `search`, and `length` beside them.
- A program that replaces `String.prototype.indexOf`, or gives an object a `valueOf`, keeps its answer.
- `scripts/prepared-byte-identity.mts`: only rows that were refused change. A module without function values gets no dispatcher:
  its size is in the result.
- Quality: one answer to "does this program have function values".
