---
id: 8585
title: "Prepared path: one shared function for `new` of a value instead of a copy at every site"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8509
related: [7777, 7978, 8142, 8455, 8509, 8538]
---

# One shared function for `new` of a value

Step 2 of 8509, on top of 8455.

## Problem

`new C(x)` where `C` is only known at run time writes at its site every construction `C` may ask for: a proxy's
(§10.5.13), a held wrapper constructor's, a TypedArray's (from a length, an array, an iterable, a TypedArray, a buffer)
and a source function's.

Counted on `c462b26dc2`, 2026-12-22, in `TypedArray/prototype/reverse/name.js` with its harness (32.9 s of CPU, 1.09 MB):

| Operation | Sites | Instructions | Share |
|---|--:|--:|--:|
| `new` of a value | 56 | 106,883 | 53 % |
| `Array.from`, `TypedArray.from` | 2 | 29,250 | 15 % |
| member reads | 462 | 11,114 | 6 % |
| everything else | | 52,863 | 26 % |

2,080 test262 files name `testTypedArray.js`. The retry limit is 10 s, the first limit 30 s.

Four of the 56 sites name a TypedArray (`new Uint8Array(x)`), with 5,215 instructions each, because `x` may be an object.

## Implementation Plan

**Structure.** One more family of shared functions, lifted by the mechanism of 7777 and 8455. No new mechanism.

| Module | Change |
|---|---|
| `src/ir/program/dynamic-construct.ts` | new: what a `new` is at its site (`dynamicNew`), the general form in its one place, and the shared function's symbol and body |
| `src/ir/program/dynamic-value-legalization.ts` | its `dyn.construct` arm and the `new` half of `expandInvocation` move there |
| `src/ir/program/dynamic-function-operations.ts` | `dynamicConstruct` goes; it was `constructValue` plus one line |
| `src/ir/objects/shared-functions.ts` | the families become a list, with `sharedConstruct` in it |
| `src/ir/program/shared-function.ts` | new: the type `SharedFunction`, out of `to-primitive-variants.ts`, which three families now use |
| `LegalizationProgram.sharedToPrimitive` | becomes `sharesFunctions`: it gates every family |

What a site writes:

| Callee | At the site |
|---|---|
| a realm constructor by name | its construction, as before |
| a TypedArray by name, of a value that may be an object | the call of the shared function |
| a source function by name | its construction with the direct call, as before. Where the program holds constructors of the realm, one layout test first, and the shared function for whatever else the name holds by then |
| any other value | the call of the shared function |

- The function is `__construct:<operand count>`. The operand count is the only selector, so the name depends on nothing
  a program happens to hold or to meet first.
- The body is the algorithm that was at the site. Nothing is copied.
- The site knows that the answer is an object, also for a TypedArray, which it did not before.
- An abort inside the function has one site id for all callers. The text stays.
- `Reflect.construct` keeps its own form: it takes a list and a newTarget.

Tried and dropped: testing for a source function first inside the shared function too. It makes `new` of a source
function about 20 % faster and `new` of a TypedArray 13 to 57 % slower (the layout test walks all built-ins for a
callee that is one), and it is not needed to keep today's speed.

### Acceptance criteria

- The new test runs source functions, realm constructors, TypedArrays, bound functions, proxies, primitive callees,
  accessors on the prototype chain and on `Object.prototype`, and reassigned names against node.
- The proving programs keep their outcome; programs that construct no value are byte-identical.
- A scoped test262 sample gives the same verdicts as the base.
- No loop is more than 5 % slower beyond the noise; Acorn's self-parse is not slower.
- Code quality: one lifting mechanism, one place for the general form, no selector but the operand count.
