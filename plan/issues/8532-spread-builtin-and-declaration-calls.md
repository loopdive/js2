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
related: [8316, 8383, 8337, 8511]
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

One rule: a call with a spread argument is a call through the callee's value. Every place that asks "is this a direct
call?" answers no for it, and the paths that exist do the rest.

- `isCalledOrDefinedMember` (`source-plain-objects.ts`), the survey of methods read as values: `x.name(...xs)` counts as
  a read, so the realm's caller holds the built-ins called `name`.
- `nativeObjectStaticCall` (`realm-static-call.ts`) and the Math arm of `from-ast.ts` decline such a call. The refusal
  for `Object` statics goes.
- `isCallee` (`function-declaration-values.ts`): the callee reads the declaration's value, so the declaration gets its
  home. #8316 calls through that home already.
- `sourceFunctionCallee` and `dispatcherResult` (`source-dynamic-provenance.ts`): the result is the dispatcher's, a
  dynamic value, also for a variable that TypeScript types as a number or a Boolean.
- Quality criterion: no new lowering, no new module, no second argument list.
- Correctness: order and single evaluation of the arguments, errors of the iterator before the call, a replaced array
  iterator, holes, empty and long lists, receivers and rest parameters as in node. A program without a spread call keeps
  its bytes.

## Result

Figures follow the measurement on main.
