---
id: 10181
title: "A for-in over a text in a variable without a type stops the program"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: npm-library-support
related: [9343, 9332, 9741]
---

# #10181 — for-in over a text of unknown type

## Problem

```js
function only(s) { let r = ""; for (const i in s) r += s[i] === "*" ? "s" : "."; return r === "s." ? 1 : 0; }
only([["*"], "*a", "*a", {}][n & 3]); // n = 1: Node 1, js2 traps with `unreachable`
```

`js.object.for-in-keys` walks objects only. #9343 made a string's object before the walk where the checker types the
receiver as a string, and left untyped receivers out, "for the size". They trap, on main f4ef8f86d.

## Implementation Plan

- `src/ir/dynamic/string-lane.ts`: `mayWalkPrimitive`, true for a type that says nothing (`any`, `unknown`, a type
  parameter) beside the primitives. The survey of the program's objects asks the lane's existing `iteratesAsString`,
  the same rule for strings.
- `src/ir/program/dynamic-object-constructors.ts`: `dynamicForInObject` serves Symbol and BigInt values too, which trapped
  as well. `OBJECT_OF_PRIMITIVE` replaces the list `WALKED_AS_OBJECT`.
- No new helper in the runtime; a receiver typed as an object compiles as before.

## Acceptance criteria

- A for-in over any primitive of unknown type lists what Node lists, additions to the prototypes included.
- A program without an untyped for-in compiles to the same bytes.

## Result

`tests/issue-10181-for-in-over-a-text.test.ts`.
