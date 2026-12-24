---
id: 9009
title: "Prepared IR path: the general construction is written once per program, and two searches are no longer quadratic"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: classes
goal: node-compatibility
sprint: current
parent: 8802
related: [8962, 8979, 8585, 8593, 8822]
---

# #9009 — the general construction once per program

## Problem

Node's whole `util` program (13,700 lines with everything it loads) took 12 to more than 25 minutes to compile. A profile
and a count of the IR (2026-12-24, main `5d460360d` with the open changes the program needs) give three causes.

1. **Copies.** The program is 4,136,520 IR instructions, and eight functions hold 80 % of them: `Reflect.construct`
   (923,176), two functions of `primordials.js` with `new C(...args)` (467,473 each), the shared `new` of one, two and
   three arguments (281,000 each), the shared `super(…)` of a built-in (230,096) and `AggregateError` (88,256).
   `Reflect.construct` writes the construction of every built-in the program names four times: with and without a
   third argument, and for a list that is a String object or not. A spread `new` writes it twice. In each of those the
   constructions of an AggregateError and of a TypedArray write the walk through everything iterable.
2. **String literals.** `planNativeStringValuePhysical` looked through all earlier references for each one: 99 % of a
   20 s profile, more than 10 minutes.
3. **Slots.** `slotSsaOf` joined the states of a branch with a new array per slot, though nearly every slot has one
   definition on both ways: about 2 minutes, 60 % of them garbage collection.

## Implementation Plan

- `src/ir/program/dynamic-reflect.ts`: Construct(target, list, newTarget) after the checks becomes the shared function
  `__construct_list`, beside the shared `new` and `super(…)`; `Reflect.construct` and a spread `new` call it. A call
  that spells its built-in keeps the one construction, which is shorter.
- `src/ir/program/dynamic-iterable-list.ts` (new): IterableToList, moved out of `dynamic-typed-array.ts`, as the
  shared function `__iterable_list` for the errors of an AggregateError and the source of a TypedArray. It answers a
  value without `@@iterator` itself: the TypedArray reads it as an array-like, the AggregateError throws.
- `native-string-values.ts`: a Map from the reference to its literal. `slot-ssa.ts`: compare first, allocate only
  where the ways differ.

Both functions exist only where the program shares its conversions (`sharesConverting`), as their siblings do.

Acceptance:

- The programs in the test agree with node; the constructions are in one function (read from the emitted module).
- A program that uses neither function compiles to the same bytes.
- Code quality: one helper table entry and one body per function, the list of an iterable has one home, no new flag.

## Result

- `util`: 4,136,520 IR instructions become 1,351,732 together with the shared own-key code of PR 8849 (2,422,083 with
  that one alone), and the program compiles in about 6 minutes instead of 12 to more than 25 (4 cores, other work running).
- All 805 programs of `scripts/prepared-byte-identity.mts` compile to the same bytes as before.
- An abort inside the shared list names "a list of values", no longer the construction that asked for it.
- `Reflect.construct` of a held built-in still ends in the run-time abort where the program names it neither as a target
  nor as a heritage. That is the rule of #8593 and unchanged.
