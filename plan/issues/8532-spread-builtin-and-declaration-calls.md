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

- A function declaration's call is direct while its arguments are counted, and otherwise a call through its value, if the
  declaration can have one (`canHaveHome`: dynamic parameters, top-level code in its module). Without a value the call
  keeps its plan, whose lowering refuses in the calling function alone, as on main. The planner
  (`program-source-direct-calls.ts`), the value reads (`declarationsReadAsValues`) and the result contract
  (`sourceFunctionCallee`) ask `hasCountedArguments`. Without a plan the binding's or member's own arm of `lowerCall`
  calls the value, so its spread exceptions go, as does the one in `directCallArityPlan`.
- A built-in's call goes through the value with any spread: `isCalledOrDefinedMember` (`source-plain-objects.ts`, so
  that the realm's caller holds the method), `nativeObjectStaticCall` (`realm-static-call.ts`) and the Math arm.
- The result of a call through a value is dynamic, also where TypeScript types it. A local that stores the result of a
  source function asks that function's result contract, since a function may only forward such a value. Results, locals
  and `var` homes then rest on each other, so one least fixpoint answers them all (`src/ir/analysis/least-fixpoint.ts`,
  taken unchanged from PR 8469): all start typed, and one becomes dynamic only for a reason that enters the cycle. It
  replaces the memo with a pending answer and the solver in `source-dynamic-locals.ts`. A result whose type no typed
  slot holds (`"negative" | 1`, `number | undefined`) is dynamic from the start (`mixesKinds`, #8668).
- A literal's elements are counted unless its file may replace the array iterator (`sourceMayReplaceArrayIterator`,
  `src/shared/intrinsic-prototype-writes.ts`): a new method on `Array.prototype` costs nothing, nor does a list with
  `next` members beside a reflective name. A write to `next` counts only with a way to an array's iterator: its
  methods, a symbol key, `Iterator.from`, a read whose key is an operand, or a read by key that may be of one of these
  methods (`mayReadByKey`, by the key values of #7628).
- Quality criterion: no new lowering, no second argument list, one fixpoint instead of three rules for cycles.
- Correctness: no program main compiles is lost; order and single evaluation of the arguments, errors of the iterator
  before the call, a replaced array iterator, holes, empty and long lists, receivers and rest parameters as in node. A
  program without a spread call keeps its bytes unless a local stores a source function's result or values form a cycle.

## Result

Measured 2026-12-22.

- The programs of the table and the forms around them agree with node: `tests/issue-8532.test.ts`,
  `tests/issue-8532-results.test.ts`.
- test262: all 218 files with a spread argument in a call, before (62056781bc: #8316's head with main eb67fb97e8) and
  after: 41 to 43 pass, none lost, 63 are negative tests, which the census skips. New:
  `Array/prototype/toLocaleString/invoke-element-tolocalestring` and
  `arguments-object/func-decl-args-trailing-comma-spread-operator`.
- The reviews' programs (2026-12-23, this version, which holds main c4b60d2dd7): of the 436 with a recorded result on
  main e28ee648be, 210 agreed with node there and 362 do here; of 110 later ones 95 there and 107 here. None is lost,
  nor any of 42 typed and module programs. A hot `f(...[a, b])` stays main's direct call: 20,000 of them in 0.2 ms,
  the program's size unchanged.
- 803 of the 805 programs of `prepared-byte-identity.mts` keep their bytes against main c4b60d2dd7 (2026-12-23,
  b848d5bfd5). The other two hold `function f(n) { if (n === 0) return 0; return f(n - 1); }`: its result is a Number
  now, not a carrier, and the program is 29 bytes smaller.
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
- The calling function aborts by name, as on main, for `ns.f(...xs)` of a namespace import, for `f(...xs)` where `f` has
  a typed parameter, and where its module imports another or runs no top-level code, since such a function has no value
  home: #8620. `Math.max(...xs)` and `Object.keys(...xs)` abort the same way in a program without top-level
  code, which installs no built-in caller.
- A literal in a pattern ignores a replaced array iterator, and a spread literal does where another file of the program
  replaces it: #8604. A replacement by code run from text is not seen.
- An iterator replaced through `getOwnPropertySymbols(Array.prototype)`, a `Proxy` trap or a parameter named `Object`
  traps at run time, on d36e99f1e4 as well.
- A file that writes a member of `Array.prototype` and also assigns a member under a symbol key
  (`C.prototype[Symbol.iterator] = f`) counts its spread literals at run time.
- `f(...[k, 1])` with a dynamic `k` that holds a string and a typed `function f(a: number, b: number)` takes the element
  as a Number unchecked and answers wrongly, as on main e28ee648be since #8622; `f(k, 1)` aborts by name: #8721.
- `r += sq(i)`, where `sq` is a closure without annotations, aborts as on main: #8609.
