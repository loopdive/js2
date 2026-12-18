---
id: 8124
title: "Prepared IR path: sync generator methods (class and object literal)"
status: done
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8123, 8038, 7840, 7844]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-18 (#8124): +8 lines. The class member unit's start (`lowerFunctionAstToIr`: its leading function
  # object, then `lowerGeneratorClosureStart` in place of `gen.start` + the statements) and the closure host's new
  # parameters; the walk itself lives in `generator-closures.ts`.
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  # 2026-12-18 (#8124): +3 lines: the leading `__function` parameter and the branch to the shared generator start.
  # The parameter must be added in the unit's parameter order (after `new.target`, before the source parameters),
  # which only this function builds.
---

# #8124 — sync generator methods on the Prepared path

## Problem

`class C { *m() {} static *s() {} }` and `{ *m() {} }` do not compile on the Prepared path: select refuses the class
(`class C has a generator method, which the Prepared path does not define yet`), and an object literal's generator
method has no all-dynamic closure contract (`closure params must have annotations`, `closure default parameter is
outside the pure numeric subset`, `closure must have a return type annotation`). #8123 built sync generator function
expressions; methods are the next largest group of the destructuring tests' iterables.

Measured on main `3df23ef29` (2026-12-18): a seeded 300-file sample (`.tmp/sample.txt`: 160 `dstr` + 140 other files of
the ES2015 edition whose path names a generator method, `shuf --random-source=<(yes)`) passes 0. Refusals: the class
refusal 187, the object literal closure contract 54, other class refusals 2; 57 are skipped (negative syntax tests).

## Implementation Plan

One mechanism, #8123's: the method's entry (parameters, patterns, defaults, `this`) runs at its call, and
`return body(F, ...entry)` hands the bound values to a derived generator body unit (`generator-closures.ts`), whose
`gen.start(F)` makes the generator object inherit `F.prototype`. A body the generator producer or the native frame
would refuse is refused there, at its lowering (`unframedBody`).

- **Object literal methods** are closures (`liftClosureBody`): `allDynamicClosure` (`source-dynamic-contracts.ts`)
  admits a generator object method, and `liftClosureBody` takes the generator start for every
  `isSyncGeneratorFunction` (`generator-selection.ts`), which now names methods too. Its function object is
  `dynamicFunctionObject(__self)` (`function-declaration-values.ts`, shared with `emitSourceCallableObject`).
- **Class methods** are units of their own (#7840) that only their trampoline calls, and a class evaluation makes a new
  function object each time, so the unit cannot read it from a home as a `function*` declaration does (#8038). Its
  contract (`classMemberContract`, `class-values.ts`) leads with the function object (`leadingFunctionObject`, beside
  #7844's `leadingNewTarget` in `IrDirectCallSignature`), the trampoline (`liftTrampoline`) passes its own `__self` as
  that object, and `lowerFunctionAstToIr` binds it (`leadingFunctionObject`, `generator-closures.ts`) and ends the
  unit's entry with the same generator start instead of `gen.start` + the statements. `this` is an entry binding like
  any other. The trampoline boxes its `__self` for that argument at every call, one allocation per call of a class
  generator method: acceptable next to the generator object the call allocates anyway. The select refusal of a generator method (`prepared-class-refusals.ts`) goes; an async generator method
  is refused as an async method.
- **Function objects**: `isSyncGeneratorFunction` gives a method the generator constructor kind (own `prototype`, no
  [[Construct]]) and the program the generator realm family; the method's property attributes are the method's
  (`defineElement`, the object literal's own define).
- **Not in scope** (unchanged refusals): `super` in a method (no home object yet, #7488), computed keys, `arguments`
  and parameter rest patterns in class members, a class inside a function.
- **Reuse:** `lowerGeneratorClosureStart` / `unframedBody` of #8123, now taking the body's statements instead of a
  function expression; the trampoline's leading-argument rule; `isSyncGeneratorFunction`. No second generator start,
  no second frame check.
- **Acceptance.** Correctness: `tests/issue-8124-ir-generator-methods.test.ts` agrees with Node (laziness, entry at
  the call, defaults, written parameters, patterns, receivers incl. `.call`, static `this`, own `prototype` per class
  evaluation, no [[Construct]], attributes, iteration by destructuring) and pins the refusal of a body the frame
  cannot hold (an object method's owner aborts; a top-level class's program refuses by name); same-base census of the
  sample with no pass → not-pass; the 1,200-file ES5 guard with no pass → not-pass. Code quality: no new module; the
  class path is one contract flag, one trampoline argument and one branch in the unit's lowering, all feeding #8123's
  start.

## Result

Same-base census (`prepared-census.mts --harness real --jobs 1`) of the 300-file sample, final code against main
`3df23ef29` (`/home/user/wt-base`):

| base `3df23ef29` | branch | won | lost |
|---|---|---|---|
| 0 | 49 | 49 | 0 |

Remaining in the sample: frame values of IR type `string` (#8038 gate 3: any property key, e.g. `assert.sameValue`
inside the body, `this.x`) 114 files, the largest by far; `arguments` uses (30); boxed frame values (7); rest elements
in class parameter patterns (18); `%GeneratorFunction.prototype%` (`Object.getPrototypeOf(m)`, used by
`verifyProperty`, #8038 open item 2).

ES5 guard (`/home/user/lanes/s5.txt`, 1,200 files, final code) against `/home/user/lanes/w10/s5-base.jsonl` (main
`3df23ef29`): 989 → 989, 0 pass → not-pass.
