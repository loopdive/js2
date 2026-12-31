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
| An operator that the flow finds no value for, since an operand only throws, counts as a number like any other numeric operator, and so does a variable that starts with one | `givesOther` in `src/ir/functions/found-types.ts` |
| The three tests touched here share how a program is compared with the JS engine; at least 12 other files still write it out | `expectSameNumber` in `tests/helpers/number-programs.ts` |

Three tests expected what is no longer so: a nested function that answers a Boolean is not proven, whatever type it
declares (`issue-8378-function-results`), `o.x **= 2` runs (`issue-7354-o7-compound-member`), and so does a function that
writes a parameter with a text (`issue-8933-written-closure-parameter`). The programs of the last two are run now.

The branch contains #9946 (PR 9760), whose rule for numeric operators the last fault needs.

### Acceptance criteria

- The cases of #8378 and the two programs above pass. Programs answer as in the JS engine on both backends where such a
  function is replaced, called with other arguments, handed on, constructed, or called before what it reads is there.
- The loop above is as fast as with an arrow function.
- Code quality: no second analysis for declared functions, no second list of numeric operators.

## Result

Best of six runs, 3,000,000 calls, WasmGC, Node 25.9 on a cloud machine with four cores, 2026-12-27:

| `g` | before | now | as an arrow function | Node |
| --- | ---: | ---: | ---: | ---: |
| `x * 2 + 1` | 61 ms | 2.7 ms | 2.3 ms | 5.8 ms |
| `x * k`, `const k` around it | 64 ms | 8.6 ms | 2.1 ms | 8.2 ms |
| `x * k + m`, `const k; let m` | 72 ms | 22 ms | 2.4 ms | 8.6 ms |
| `s = s + x`, `let s` | 55 ms | 41 ms | 3.7 ms | 17 ms |

- The cases of #8378 pass, on main three fail. A fourth case fails since #9857, for a good reason, and is
  adapted: what a call does is known now, so a variable of any type needs no slot across it either. 19 of the 22 functions of the new test have the right answer on main too:
  they are there for what the change could break. The two faults of #9554 and the size of the module fail there.
- About 700 programs answer as in Node: 100 written ones and 60 random programs of 12 functions each before the review,
  300 written and 210 random ones by the reviewer, most of them on both backends.
- 31 test files with number programs, run with all their functions moved into a function (1,602 cases): every answer is
  right, and what fails, since it asks for sizes, proven signatures or the realm, fails on main in the same way.
- Simplified: one step "what this expression hands on" for the two questions about operands in `found-types.ts`; one
  name, `form`, for what a known closure gets and gives.

## Review

A reader with fresh context found no wrong answer, no crash and no refusal that this change brings. Repaired since: three
comments that were no longer true, the second name of the form, the repeated walk over operands. Kept: `entry-lexicals.ts`
asks for the annotations and the known closure, `function-hoisting.ts` for the signature that follows from the two,
because the first has no resolver to ask.

## Open

- A function that reads or writes a `let` or `const` around it still does so through a cell of any type, made at the
  entry (`entry-lexicals.ts`), since it can run before the declaration. An arrow function can't, hence the difference in
  the table.
- `let w = true; w = fail() * 2`, where `fail` only throws, in a program that also has an object literal with a layout of
  its own: the module is refused, as on main. `localStorage` in `src/ir/classes/sealed-locals.ts` gives `w` a Boolean's
  slot, because the flow finds no other value.
- `v = v + null` with a number `v` is refused, as on main.
