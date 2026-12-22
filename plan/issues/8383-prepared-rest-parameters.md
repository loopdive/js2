---
id: 8383
title: "Prepared: rest parameters"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: s
feasibility: hard
reasoning_effort: max
task_type: feature
area: ir
language_feature: rest-parameters
sprint: current
goal: ir-full-coverage
related: [7926, 7928, 7562, 7717, 8151, 8316, 8314, 8341]
assignee: "ttraenkler/senior-dev-8332"
---

# #8383 — rest parameters on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, target standalone) no function with a rest parameter
compiles. Probes on main `adcc447cba`, 2026-12-21, one program per form:

| Form                                           | Refusal                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| `var f = function (a, ...r) {}`                | `module-level closure binding 'f' not in module-init Slice 2 scope`      |
| `var g = (...r) => …`                          | the same                                                                 |
| `var o = { m(a, ...r) {} }`                    | `closure params must have annotations`                                   |
| `function h(a, ...r) {}`                       | `rest/default/optional param not in Phase 1 IR scope`                    |
| `class C { m(a, ...r) {} }` and a constructor  | `class C has a rest or optional parameter, which the Prepared path …`    |

All five have one cause: the all-dynamic function contract (#7354 Fa) excludes a rest parameter, so the literal falls
to older typed paths that refuse it for their own reasons.

Who needs it: `harness/temporalHelpers.js` (`checkSubclassingIgnored`, an object-literal method; 1,477 Temporal files
include the helper), `harness/deepEqual.js` (16 files), and 161 test files outside `intl402` and `staging` that
declare a rest parameter themselves (census by regular expression over `test262/test`, 2026-12-21).

The message `closure params must have annotations` is not specific to rest parameters. An `async` object-literal
method without one gives the same message (probe `var o = { async m(a) { return a; } }`), because an async literal has
no all-dynamic contract either. So the ES2017 files that stop at that message are most likely async literals and
belong to the async lane; this issue does not move them.

## Implementation Plan

### Mechanism

The entry of a dynamic function already has what a rest parameter needs. The dispatcher publishes the argument count
and the arguments beyond the formals (the "extras"), and the entry of a function that builds its `arguments` object
takes both as one argument vector (`entryArgumentsObject`, #8151). A rest parameter is the tail of that vector.

- **The rest parameter keeps a slot of its own in the signature.** The argument at its index arrives in the slot, the
  ones after it are extras. Every module that counts parameters against the signature stays true, and nothing in the
  closure ABI changes.
- **`length`** (§15.1.5 ExpectedArgumentCount) stops at the first default or at the rest parameter. The signature's
  `defaultParamStart` already carries that count for defaults; the rest parameter uses the same field.
- **The entry** takes the arguments vector where it takes the count, before a default's initializer or a nested call
  can replace the published values, and makes the Array there. Making it early is not observable.
- **The Array** is made by the program legalization from a helper call (`__ir_argument_array(vector, from)`), as
  `super(...)` and the class heritage checks are. No runtime body is added.

### Where the code goes

| Module                                        | Change                                                                                                                            |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `src/ir/functions/arguments-object.ts`        | `entryArguments` (count and vector, extracted from `entryArgumentsObject`), `takeEntry` (the rest Array); an object frame keeps its vector     |
| `src/ir/functions/parameter-entry-bindings.ts` | `endsExpectedArguments`; a rest parameter binds in the entry; the class refusal no longer names it                |
| `src/ir/dynamic/source-dynamic-contracts.ts`  | the all-dynamic contract admits a rest parameter; a program with one publishes the count at direct closure calls                   |
| `src/ir/functions/source-closure-invocation.ts` | `fixedClosureParameters` counts the rest slot and takes the public length from `endsExpectedArguments`                            |
| `src/ir/functions/direct-call-arity.ts`       | a direct call of a declaration with a rest parameter publishes the count and the extras                                           |
| `src/ir/from-ast.ts`                          | the two entries (declaration, closure) ask for the rest Array; a local closure called with more arguments goes to the dispatcher  |
| `src/ir/program/dynamic-array-like.ts`        | `argumentArray(vector, from)` and its helper rung                                                                                 |
| `src/ir/program/dynamic-proxy-invocation.ts`  | its private `argumentArray` is removed; the proxy trap's list uses the shared one                                                 |
| `src/ir/objects/source-plain-objects.ts`      | a rest parameter makes an array, as an array literal does                                                                         |

Reuse and duplicates removed: `entryArgumentsObject` and the rest Array share `entryArguments`; the proxy trap's
argument list and the rest Array share `argumentArray`; a pattern as rest parameter (`...[a, b]`, `...{ length }`)
is the existing entry destructuring over the Array.

### Acceptance

Correctness:

- The five forms compile and agree with Node: values, `length`, a fresh ordinary Array per call, calls of lower, equal
  and higher arity, directly, through the dispatcher, `apply`, `bind`, `new` and a built-in's callback.
- The Array is taken before a nested call or a default's initializer runs.
- No file of the measured list that passes on main fails after.

Code quality:

- One function makes the entry's count and vector, one makes an Array of a vector. No second copy of either.
- No new parameter on the closure ABI, no field on the signature type, no runtime body.
- No function over the function budget and no file over the LOC budget without a grant.

## Result

Measured on 2026-12-21 and 2026-12-22 with `POOL=1`, `TEST262_COMPILER_PATH=ir`, target standalone, honest oracle, on
177 files: the 161 test files outside `intl402` and `staging` that declare a rest parameter, and the 16 that include
`deepEqual.js`. Before: run `r0`, bundles built from main `adcc447cba`. After: run `r3`, the same tree with this
change. Both ran on a box shared with other lanes.

|                 | pass | compile error | fail | compile timeout | skip |
| --------------- | ---- | ------------- | ---- | --------------- | ---- |
| Before (`r0`)   | 101  | 71            | 2    | 2               | 1    |
| After (`r3`)  | 111  | 38            | 23   | 4               | 1    |

Ten files turn green and none that passed fails: six of the eleven in `language/rest-parameters` (3 → 9 pass), three
arrow-function syntax files and `Promise/any/invoke-resolve-get-once-no-calls.js`.

The gain is small because a test that declares a rest parameter usually uses something else the path lacks. The 65
files that still do not pass, by first cause (run `r3`): spread in a call or an array literal 20, a `super` reference
9, async literals 8, a built-in the realm cannot call yet (`getOrInsertComputed`, a `Promise` subclass) 8, compile
timeout 4, `arguments` next to a rest parameter 5, a closure capture gap of the backend 5, a class in a block 3,
others 3, one skipped proposal file. Of the 71 compile errors 33 are gone: 10 files pass, 21 compile and stop at run
time at one of those causes (each a named abort), and 2 now reach the compile timeout.

The two files named in the task:

- `harness/temporalHelpers.js` no longer stops at its rest parameters. A program that includes it now stops at
  `class MySubclass is declared inside a block or function` (#8329), probe on this tree.
- `Map/prototype/getOrInsertComputed/check-callback-fn-args.js` compiles and stops at run time: the realm has no
  `getOrInsertComputed` yet. The same program without a rest parameter stops the same way (probe).

`harness/deepEqual.js` is blocked before and after by `closure capture closure needs its actual native carrier owner`;
a copy of the harness without its three rest parameters stops there too (probe), so that gap is independent.

Tests: `tests/issue-8383-prepared-rest-parameters.test.ts` (5 batched programs against Node, the abort bodies, the
setter rule). Two rows that pinned
the old class refusal of a rest parameter were removed from `tests/issue-7844-prepared-new-target.test.ts` and
`tests/issue-7961-prepared-class-elements.test.ts`.

A setter takes exactly one parameter that is not a rest parameter (§15.4 PropertySetParameterList). The early-error
check for setters, one rule for classes and object literals (`early-errors/node-checks.ts`), did not look at the rest
token; `class C { set v(...r) {} }` was refused only because no rest parameter compiled. The rule now names it.

## Not covered

- **`arguments` beyond `arguments.length` in a function with a rest parameter**, `arguments[i]` and a rebinding of
  `arguments` (#8269) included (`rest-parameters/no-alias-arguments.js`, `arguments-object/unmapped/via-params-rest.js`).
  The function compiles and aborts at run time when it is called; a test row pins each form. A direct call that passes
  more arguments than the function has parameters is refused at compile time instead (`call to f has 3 args, expected
  1`), as for a function without a rest parameter. The entry builds an arguments object only for a simple parameter
  list (`mappedArgumentNames`); a default or a pattern has the same limit today.
- **`new C(...args)`, `f(...args)` through a value, `[...args]`**: spread, the other direction (#8316, #8337).
- **Async literals and async methods** with a rest parameter: they have no all-dynamic contract yet (async lane).
