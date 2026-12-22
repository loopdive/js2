---
id: 8532
title: "Spread arguments in calls of built-ins and function declarations on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: spread
goal: ir-full-coverage
related: [8261, 8316, 8337, 8383, 8434, 8511, 8518]
depends_on: [8316]
---

# #8532 -- Spread arguments in calls of built-ins and function declarations

## Problem

#8316 collects the arguments of a spread call through the iterator protocol and hands them to the dispatcher. On its
head e1557c28cb that reaches a function held in a variable or a member, but not the commonest forms:

| Program | Result |
| --- | --- |
| `a.push(...xs)`, `a.concat(...xs)`, `a.slice(...xs)` | "call through a value of a built-in the realm cannot call" |
| `Math.max(...xs)`, `Math.max(1, ...xs, 9)` | refused: "Math.max not in IR whitelist" |
| `Object.keys(...[o])` | refused: "Object.keys with a spread argument" |
| `f(...xs)`, `f` a function declaration | refused: "dynamic-length spread args not in slice 8a" |
| `function g(...args) { return f(...args); }` | the same refusal |

With `a.push.apply(a, xs)` anywhere in the program, `a.push(...xs)` answers right: the call is built, but nothing
reserves the built-in for it.

## Implementation Plan

One question, `src/ir/functions/counted-arguments.ts`: does the source tell how many arguments the call passes? A dense
array literal's spread does (`f(...[a, b])`), any other spread does not.

- A function declaration's call is direct while its arguments are counted, and otherwise a call through its value. All
  that ask "is this call direct?" ask `hasCountedArguments`: the planner (`program-source-direct-calls.ts`, for a name,
  an import and a namespace's member), the value reads (`isCallee`), and the result contract (`sourceFunctionCallee`).
  Without a plan the binding's or member's own arm of `lowerCall` calls the value, so its spread exceptions go, as does
  the one in `directCallArityPlan`.
- A built-in's call goes through the value with any spread: `isCalledOrDefinedMember` (`source-plain-objects.ts`, so
  that the realm's caller holds the method), `nativeObjectStaticCall` (`realm-static-call.ts`) and the Math arm.
- The result of a call through a value is dynamic, also where TypeScript types it. A local that stores the result of a
  source function asks that function's result contract (`resultCarries`), since a function may only forward such a value.
- Quality criterion: no new lowering, no new module, no second argument list.
- Correctness: no program main compiles is lost; order and single evaluation of the arguments, errors of the iterator before the call, a replaced array
  iterator, holes, empty and long lists, receivers and rest parameters as in node. A program without a spread call keeps
  its bytes.

## Result

Measured 2026-12-22.

- The programs of the table and the forms around them agree with node: `tests/issue-8532.test.ts`.
TEST262
- Time per call with 10,000 elements, load 60 on the machine: `Math.max(...xs)` 5 ms, `a.push(...xs)` 10 ms, `f(...xs)`
  with a rest parameter 7 ms; node 0.07 ms. `Math.max.apply(null, xs)` takes 1 ms here. The difference is #8316's
  collecting: each element is defined on the list under a string key. Dense array storage (#8434) is the cure.
- Four programs without a spread argument in such a call keep their bytes.

### Not covered

- `Math.floor(...[1.5])` and the other one-argument methods stop at "call through a value of a built-in the realm cannot
  call" until #8511 lands; on a trial merge with it `floor`, `sign`, `trunc`, `round` and `imul` agree with node,
  `hypot` and `log2` keep the named abort. `splice` waits for #8518.
- `String(...xs)` and `Number(...xs)` end in the same abort. `parseInt(...xs)`, `isNaN(...xs)`, `Number.isNaN(...xs)`,
  a spread in an optional call (`o?.m(...xs)`) and in a call of a parenthesised callee are refused.
- `new C(...xs)` belongs to #8337, a spread in an array literal to #8261.
- `a.unshift(...xs)`, `Array(...xs)` and `Function(...xs)` end in the named abort of a built-in the realm cannot call.
- `f(...xs)`, where `f` is in a module without top-level code: such a module gives its functions no value home, and the
  call has no plan ("no exact AST-site plan").
- A spread literal ignores a replaced array iterator, as a pattern's literal does on main: #8604.
- `r += sq(i)`, where `sq` is a closure without annotations, aborts as on main: #8609.
