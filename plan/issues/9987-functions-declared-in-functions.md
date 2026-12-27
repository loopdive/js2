---
id: 9987
title: "Calls of a function that is declared inside another function pass numbers as values of any type"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
language_feature: closures, type-inference
es_edition: multi
goal: ir-full-coverage
related: [7354, 8378, 9018, 9173, 9554, 9946]
assignee: "ttraenkler/number-loops"
origin: "Three cases of tests/issue-8378-function-results.test.ts that fail on main 2e9780cee7."
---

# #9987 — functions declared in functions

## Problem

```js
export function r() {
  function g(x) { return x * 2 + 1; }
  let s = 0;
  for (let i = 0; i < 3000000; i++) s = s + g(i);
  return s;
}
```

takes 62 ms, Node 6 ms. With `const g = (x) => x * 2 + 1` or with `g` outside of `r` it takes 2 ms: the compiler proves
the numbers of functions at the top level (#9065) and of function literals (#9173), but not of these. Until #9018 (PR
8913, on main since 2026-12-25) a TypeScript file could help with `function g(x: number): number`. Since then a type is a
hint, and three cases of `tests/issue-8378-function-results.test.ts` fail.

Two faults of #9554 (PR 9511, on main since 2026-12-26) stood in the way. Both refuse a function, `assignment to "v"
(f64) got dynamic`, which throws when it is reached:

```js
const g = (p) => { let v = 0; p = p + 1; v = p; return v; };   // a parameter that the function writes

function area() { throw new Error("abstract"); }
let total = 1;
total = total + area() * 2;                                    // a number made of a value that never comes
```

## Implementation Plan

| Change | Where |
| --- | --- |
| A function declared inside another one is a closure like the literals: known if every call is a plain `f(…)` that reaches known closures only | `src/ir/functions/known-closures.ts`; what was named after literals there and in `proven-types.ts` is named after closures |
| Its proven type is none that the source gives, so the entry of the function around it still makes it, and the `let` and `const` that it reads | `src/ir/functions/entry-lexicals.ts` |
| A parameter that a known closure takes as a value of any type is one for its reads too, whatever the flow finds it to hold | `parameterIsDynamic` in `src/ir/dynamic/source-dynamic-contracts.ts` |
| An operator that the flow finds no value for, since an operand only throws, counts as a number like any other numeric operator, and so do the variables that would hold it | `wouldBeNumber` in `src/ir/functions/found-types.ts` |
| Three tests wrote out how a program is compared with the JS engine | `expectSameNumber` in `tests/helpers/number-programs.ts` |

Two tests expected what is no longer so: a nested function that answers a Boolean is not proven, whatever type it
declares (`issue-8378-function-results`), and `o.x **= 2` runs (`issue-7354-o7-compound-member`).

The branch contains #9946 (PR 9760), whose rule for numeric operators the last fault needs.

### Acceptance criteria

- The cases of #8378 and the two programs above pass. Programs answer as in the JS engine on both backends where such a
  function is replaced, called with other arguments, handed on, constructed, or called before what it reads is there.
- The loop above is as fast as with an arrow function.
- Code quality: no second analysis for declared functions, no second list of numeric operators.
