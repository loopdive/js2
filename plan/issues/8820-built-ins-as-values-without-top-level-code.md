---
id: 8820
title: "Prepared path: a module without top-level code is refused where it reads a built-in as a value"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: builtin-constructors
goal: ir-full-coverage
sprint: current
parent: 7557
related: [8142, 8663, 8749]
---

# A built-in read as a value in a module that runs no top-level code

## Problem

`export function test() { const o = [Array]; return o.length; }` is refused at compile time: "physical setup cannot be
materialized (10 gaps): intrinsic callable js.closure.call:0 needs runtime function materialization". The regression came
with #8663, which holds every constructor read as a value; the same refusal existed before for `String`, `Number`,
`Object` and for built-ins called through a value (`const m = Math.max; m(1, 7)`), since #8142 and #7557.

Cause: the realm's built-in caller is a closure that module-init installs (`emitRealmBuiltinCaller`). The program facts
said that the caller exists wherever a built-in is read as a value, also where no source has a module-init. Such a program
then "creates function values", so ToPrimitive calls the dispatcher, but no closure exists and the dispatcher is never made.

Measured on 2026-12-23, module goal, the body inside `export function test()`: before #8663 is 00c134ae8e, main is
22a403e960.

| Body | Before #8663 | main | With this change |
|---|---|---|---|
| `[Array]`, `[Map]`, `[Date]`, `[TypeError]`, `[Uint8Array]`, `RegExp.name`, `C = Array; C(3)`, `new C(…)` of RegExp | right | refused | right |
| `[String]`, `[Number]`, `[Object]`, `S = String; S(5)`, `m = Math.max; m(1, 7)`, `O = Object; O.keys(…)` | refused | refused | right |
| `Array[k]` with a computed `k`, also as a write | run-time abort | refused | run-time abort, the same bytes |
| `[1, 2].map(String)`, `Math.max.apply(…)`, `hasOwnProperty.call(…)`, `Reflect.apply(…)` | refused | refused | compiles; the call is a run-time abort |
| `Reflect.construct(Array, [3])`, `Promise.resolve(1)` | refused | refused | refused, another gap |

## Implementation Plan

- Where: `programFacts` (`src/ir/dynamic/source-program-facts.ts`), the one place that decides `builtinCaller`. The fact
  now also asks whether some source runs top-level code; the caller of `programFacts` knows it from the planning identity
  (`moduleInitUnitIdBySourceFile`), which it already holds. No new walk.
- Reuse: without the caller, `objects.functions` is false and the existing forms for a program that creates no function
  value answer (`builtinOnly` in `ordinary-to-primitive.ts`, the abort of a dispatched call). They need no change.
- Not here: what a constructor that is only compared costs (#8749).

Acceptance:

- The first two rows answer as Node does, as a module and in a script (`tests/issue-8820-*.test.ts`).
- A program with top-level code compiles to the same bytes.
- Quality: one condition at the existing question, no second place that knows about the missing initializer.

## Result

The change adds one input to `programFacts` and one condition. The 805 programs of
`scripts/prepared-byte-identity.mts` give the same output before and after (2026-12-23, 22a403e960). No test262 verdict can
change by it: a test runs as a script with its harness, whose top-level code gives every such program a module-init, and
for those the new condition is always true. (A `raw` test without the harness and without any statement would have been
refused before, so it could only gain.)
