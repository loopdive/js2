---
id: 10790
title: "A function that calls a parameter in a loop has a version for the function literal that a call passes"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
related: [9569, 9805, 10748, 10764, 10780]
assignee: "ttraenkler/claude-number-arrays"
layer-budget-allow-middle:
  count: 223
  reason: "2026-12-31: two new passes, versions for function literals and ToNumber of a number or undefined. The questions that they share with inline-callbacks.ts are one module now, which takes 40 lines out of that pass; nothing else in the layer does this work."
---

# A function that calls a parameter in a loop has a version for the function literal that a call passes

## Problem

```js
function reduce(a, f, init) { let acc = init; for (let k = 0; k < a.length; k++) acc = f(acc, a[k]); return acc; }
reduce(data, (a, b) => a + b, 0);
```

Over 100 numbers of a proven array (#9115) this takes 399 ns, in V8 about 95 ns. `reduce` does not know which function `f` is, so each turn
makes general values of the total and the element and calls through the closure. #9805 copies such a helper into its caller, but only one
without a loop.

## Implementation Plan

- `src/ir/passes/callback-versions.ts` (new), beside the other passes that make versions (`constant-arguments.ts`, `whole-number-versions.ts`),
  on their shared parts in `function-versions.ts`: for a call that passes a new function literal for a parameter that the callee only calls,
  and calls in a loop, it makes
  - `literal$called`, the literal with its captures as parameters, and
  - `reduce$caller`, which gets the captures in place of the function and calls `literal$called` directly.
  `inline-small.ts` then copies the literal into the loop, and the unused closure goes.
- `src/ir/analysis/value-calls.ts` (new): what a call of a value calls, whether a literal takes its arguments as they are, and which literal a
  closure is of. `inline-callbacks.ts` had these questions to itself, some of them several times; both passes ask them there now.
- A call that finds its function at run time (`js.closure.call:N`) counts if it gives at least as many arguments as the literal takes.
- No version: the parameter is used in any other way; the literal reads its call (`this`, `arguments`, `new.target`) or its own function
  object, or suspends; the callee is itself a closure's function, which finds its captures through its first parameter. A literal has one
  version, for its first place, a call gets a version for one of its literals, and a function has 8 at most, since each is a copy of it.
- `src/ir/passes/number-of-joins.ts` (new): ToNumber of an element that is a number or undefined asks only for undefined, and the conversion
  stands in a rare arm. Without that the loop has a call in its usual turn and gets no copy for its usual turns.
- `initializesFunction` in `core/node-questions.ts` replaces two lists of the calls that give a new function its properties;
  `scalar-records.ts` knew only one of the two calls, so an unused closure stayed.

Code quality: one concern per new module, no second copy of a version's parts, and one question for "takes general values".

Acceptance: both cases below at least as fast as V8, all answers those of the JS engine on both backends, no loss in the speed guard.

## Result

ns per 100 numbers, best of several runs on 2026-12-31, main a0db2baab0 against this change, in a program with a class:

| case | before | after | V8 |
| --- | --- | --- | --- |
| `reduce(data, (a, b) => a + b, 0)`, whole numbers | 399 | 96 | 92 to 97 |
| the same with fractions | 665 | 74 | 74 to 82 |

Programs without a constructor have no proven arrays yet and stay at about 700 ns.

Known limits: a helper that is itself a local function gets no version yet.

Tests: `tests/issue-10790-callback-versions.test.ts`.
