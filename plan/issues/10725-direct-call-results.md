---
id: 10725
title: "A number that a recursive function answers is refused as the value of a number variable"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: functions
goal: performance
sprint: current
horizon: s
es_edition: ES5
assignee: ttraenkler/claude
related: [9045, 9410, 9569, 10696]
---

# #10725: The result of a direct call has the type that the declaration answers with

## Problem

Found on main d307630f06 on 2026-12-31 by comparing a small parser with Bun AOT:

```js
function hash(h, n) {
  if (n.value > 3) return hash(h, n.left);
  return 0;
}
export function parse(reps) {
  var h = 0;
  h = hash(0, { type: "A", value: reps });
  return h;
}
```

`parse` was refused with `assignment to "h" (f64) got dynamic`; a native program threw that when it reached `parse`.

The checker says that `hash` answers a number, so its contract does too, and `h` is planned as a number
(`source-dynamic-locals.ts`). The object literal has fixed fields, so the call goes directly to the code of `hash`
(#9045). The result type of that code comes from another analysis, which knows nothing of `n.left` and says "any value".
The entry of the function object converts the result to the contract (`lowerSealedDeclaration`), the direct call did not.

## Implementation Plan

- `lowerCallOffVectors` in `src/ir/from-ast.ts` is the one place where from-ast takes the value of such a call. It
  converts the value to the result type of the call's plan (`cx.directCalls`), with `unboxed`, as the entry does.
- `lowerCall`, which calls it, names its lowering host once instead of three times.

Acceptance: the program above compiles on both backends and agrees with Node; no Octane program and not Acorn is slower;
`from-ast.ts` does not grow.

## Results

- `tests/issue-10725-direct-call-results.test.ts`: 3 programs that were refused and 1 whose result can be undefined, each
  on both backends. Without the change the 3 programs fail.
- Emitted code of Acorn (both backends) and the six Octane programs of `check:speed`: identical.
- `from-ast.ts` is 4 lines shorter.

## Review

A reviewer with fresh context compiled about 140 programs on both backends and found none that is wrong. Findings:

- Two of the first tests (a boolean, a text) never reached the conversion: replaced.
- `unboxed` reads any planned type but a text and a boolean as a number. Contracts of other types (vectors, callables)
  did not reach it in any program. The entry of the function object converts by the same call (`lowerSealedDeclaration`),
  so both would have to change together; left as it is.

## After the merge queue

The merge queue parked the first version: the conversion also stood behind a call that a function returns, so a chain of
100,000 tail calls ran out of stack (`issue-8456-linear-program-passes`, #8731). A `return` converts what it gets, so that
such a call (`returnsCallOf`) keeps its value as it is.
