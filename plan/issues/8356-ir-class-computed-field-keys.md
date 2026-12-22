---
id: 8356
title: "Prepared IR path: computed keys of instance fields, evaluated at the class definition"
status: in-progress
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

Acceptance: the refused files pass where nothing else blocks, none is lost, a program without such a class keeps its
bytes, and `tests/issue-8356-*.test.ts` agrees with Node on order, one conversion and one set of keys per evaluation.
Code quality: one way to hold a key for both placements, one module for realm records, no new contract flag.

## Result

To be measured.
