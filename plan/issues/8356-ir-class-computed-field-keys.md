---
id: 8356
title: "Prepared IR path: computed keys of instance fields, evaluated at the class definition"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2022-class-elements
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: class-fields
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8336]
related: [8159, 8167]
---

# #8356 — computed keys of instance fields on the Prepared path

## Problem (measured)

After #8336 a class is refused at select when an instance field has a computed key: the definition evaluates the key
once, but each construction defines the field, in another unit. 170 of the 475 files that use public fields only stop
at this refusal (census of 2026-12-22, head c699738e4d of #8336's branch).

## Implementation Plan

1. **A record of the lowering's own in the realm** (`objects/realm-record.ts`, new): a null-prototype object no
   program value reaches, with `setRecordSlot` / `recordSlot`. A derived constructor's `this` binding is one already
   (`derived-constructors.ts`), with its own copies of the define and the read; it moves to the helper.
2. **The class's record** (`classes/class-values.ts`): each evaluation of a class with an evaluated field key makes
   one. `emitClassValue` evaluates and converts such a key in element order with the class's other keys and stores it
   under the element's position, for static and instance fields alike.
3. **Hand-over**: the class's function object captures the record beside a derived class's heritage. Both initializer
   units of such a class take it as their second parameter, in place of the static unit's one parameter per key. The
   trampoline passes it; an explicit derived constructor finds it in its frame's record, so no unit's contract grows.
4. **Select** (`prepared-class-refusals.ts`): only a decorator is left as code a definition runs and no lowering
   takes, so the list of evaluated kinds goes. A class nothing reads takes part when it evaluates a field key.

Review, 2026-12-22: `evaluatedFieldKey` (`shared/class-syntax.ts`) is the one question whether the definition evaluates a
field's key, for making the record and for storing in it: it also answers for an auto-accessor without an initializer in
a class nothing reads, and not for an erased TypeScript field. `defineElement` builds its attributes with
`realm-record.ts`, and `runInitializer` lives with the parameters it passes (`class-initializer-units.ts`).

Acceptance: the refused files pass where nothing else blocks, none is lost, a program without such a class keeps its
bytes, and `tests/issue-8356-*.test.ts` agrees with Node on order, one conversion and one set of keys per evaluation.
Code quality: one way to hold a key for both placements, one module for realm records, no new contract flag.

## Result

Measured 2026-12-22 with `scripts/ir-census/prepared-census.mts --harness real`: 5ea9323809 (this branch on #8336's
eca860efab, main 23f541439f) against c699738e4d (#8336's branch, main 14342e0bf5).

- Files with public fields only (475): 205 to 334 pass. All 270 that did not pass and every third of the 205 ran.
- Guard sample, 259 files that passed before (every eighth with `class` in its path, every 20th other): none lost.
- `scripts/prepared-byte-identity.mts`: 805 rows, identical on eca860efab and 5ea9323809.
- Not run: the full guard, the rest of the ES2022 cluster, the official runner.

What still blocks the 141 others: 45 a direct `eval` in an initializer, 27 a `const f = function () {}` read from another
unit or chunk (no class code), 25 a class inside a function or block (#7842), 12 a key that makes a function, 16 a
logical assignment or `??` in the key, 2 a key whose ToPrimitive answers a Symbol, and single causes.

After #8421 (2026-12-23): a class inside a function or block, which 25 of the files above are, has its initializers as
closures (#8336). They take the record as the units do, so nothing here differs for them. The files were not run again
on this head.
