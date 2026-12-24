---
id: 8984
title: "IR: a function that passes `arguments` on cannot call its own parameter"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: arguments
es_edition: ES5
goal: ir-full-coverage
related: [7354, 8885]
---

# #8984 — Calling a parameter that `arguments` maps

## Problem

```js
var f = function (g) { var all = [...arguments]; return g(1); };
f(function (x) { return x + 1; }); // aborts: direct call to "g" has no exact AST-site plan
```

In sloppy code a function that lets its `arguments` object escape keeps its parameters in that object. Such a parameter
is bound as a `mappedParameter`. `heldType`, which says what a binding holds, had no answer for that kind, so the call
did not count as a call of a dynamic value and the function was refused.

36 test262 files stop there (`yield-star-async-{next,return,throw}.js` in every form of async generator, CI's IR run of
`cbb0964c`, 2026-12-24): the thenables of the file read `arguments` and call `resolve`.

## Implementation Plan

`heldType` (`src/ir/functions/closure-captures.ts`) answers the parameter's type, which is dynamic. The call then takes
the arm every dynamic binding takes; no new arm. The other users of `heldType` profit without a change.

Acceptance: the 36 files pass; calls, constructions and optional calls agree with node, also after a write through
`arguments` and from a nested function; no other binding kind changes.

## Result (2026-12-24)

All 36 files pass, and the nine programs of `tests/issue-8984-calling-a-mapped-parameter.test.ts` agree with node.
Two of them, the optional call and the construction, already passed.

Still refused, as before: a generator or async function that is nested in such a function and uses the parameter ("a
generator's frame cannot hold its mappedParameter").
