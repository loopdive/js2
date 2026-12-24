---
id: 8893
title: "A destructured literal ignores a prototype that a method of the constructor changed"
status: ready
created: 2026-12-24
updated: 2026-12-24
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: destructuring
goal: ir-full-coverage
sprint: current
related: [8624, 7106]
---

# #8893 — a destructured literal ignores a hidden prototype change

## Problem

Wrong answers, no abort, on WasmGC and linear memory (202acf31fe, which is on main):

| Program | JavaScript | js2 |
| --- | --- | --- |
| `Array[0] = function () { this.prototype[Symbol.iterator] = function* () { yield 5; }; }; Array[0](); var [x] = [1];` | `x` is 5 | 1 |
| `Array[0] = function () { this.prototype[1] = 9; }; Array[0](); var [x, y] = [1, , 3];` | `y` is 9 | `undefined` |
| `Object[0] = function () { this.prototype.k = 9; }; Object[0](); var { k } = { a: 1 };` | `k` is 9 | `undefined` |

The same programs with `Array.prototype` and `Object.prototype` spelled out are right.

## Cause

`planLiteralPattern` in `src/ir/bindings/literal-pattern-plan.ts` takes the literal apart if `sourceMayPatchPrototype` says that no
code changes the prototype. That scan looks for the prototype's name. A method called on the constructor sees the constructor as
`this` and needs no name. #8624 closed this gap for string methods and number vectors: `prototypesArePristine`
(`src/ir/realm/pristine-prototypes.ts`) also asks `sourceConstructorMembers`, which knows the uses of a constructor that run no
code of the program.

## Solution

Ask the same question here. The plan looks at one file only, so a change in another module needs a look, too.

These ask the old scan as well: `loop-counter.ts`, `dynamic-home-open-object.ts`, `source-dynamic-provenance.ts`,
`object-statics.ts`, `wrapper-construction.ts`, `prepare-ordinary-object-access.ts`, and `select.ts` and `realm-keys.ts` under
`src/legacy/ir-bridge/selection`. Programs of the same kind for a wrapper's `toString` and `valueOf`, `hasOwnProperty`, a missing
property, `join` and `split` answer right today. The others were not tested. The best place for the repair may be
`sourceMayPatchPrototype` itself; that costs the fast path in programs that use a constructor in an unusual way.

## Acceptance

- The three programs answer as in JavaScript on both backends, each with a line of top-level code: without one, some programs
  abort before they can answer wrongly.
- Each user of `sourceMayPatchPrototype` named above has such a program or a reason why it needs none.
- The modules of `benchmarks/suites` and the Acorn module do not change.
