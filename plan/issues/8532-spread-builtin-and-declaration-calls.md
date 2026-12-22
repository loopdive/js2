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

Measured 2026-12-22.

- The programs of the table and the forms around them agree with node: the 22 cases of `tests/issue-8532.test.ts`.
- test262: all 218 files with a spread argument in a call, before (62056781bc: #8316's head with main eb67fb97e8) and
  after: 41 to 43 pass, none lost, 63 are negative tests, which the census skips. New:
  `Array/prototype/toLocaleString/invoke-element-tolocalestring` and
  `arguments-object/func-decl-args-trailing-comma-spread-operator`. Three more compile, or get past the spread, and stop
  at the next limit. Before, 6 files stopped first at one of the refusals above; the others stop earlier at classes,
  `Proxy` or `import()`.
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
- `return f(...xs)`, where `f` returns nothing, is refused as any `return` of such a call through a value is ("source
  declaration and prepared callable slots disagree"); without a spread the direct call works.
