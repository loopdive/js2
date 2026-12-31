---
id: 10131
title: "The rest of the decorators proposal, and a clear error for TypeScript's older decorators"
status: done
sprint: current
created: 2026-12-27
completed: 2026-12-27
priority: high
goal: ir-full-coverage
language_feature: decorators
related: [9161, 7842]
---

# #10131 — context of decorators, decorated auto-accessors, older decorators

## Problem

js2 runs the decorators of classes, methods, accessors and fields (#9161). A program that uses `addInitializer`, `access`
or `metadata` of the context, or decorates an auto-accessor, is refused. Code for TypeScript's older decorators
(`experimentalDecorators`) compiles where its shape happens to fit, and then the decorator gets a context where it expects
a property key: a wrong answer without a word.

## Implementation Plan

- `src/ir/functions/built-in-function.ts` (new): CreateBuiltinFunction for steps written as IR, over the lifted functions
  and `initializeFunctionObject`, which is split out of the lowering of function objects.
- `src/ir/classes/extra-initializers.ts` (new): what `addInitializer` adds, as a list in realm records; the initializer
  units of the class run it.
- `src/ir/classes/decorator-context.ts` (new): the context object with `access`, `metadata` and `addInitializer`. It takes
  the context out of `class-decorators.ts`.
- `auto-accessor-text.ts`: the decorators stay on the storage field, `class-values.ts` decorates the pair of functions.
- `src/checker/older-decorators.ts` (new): in TypeScript sources, a decorator of a parameter, one that asks for a third
  argument and one whose second parameter takes only property keys are errors that name the line and the reason.
- Acceptance: the answers equal Node's on TypeScript's down-level output; the 31 test262 files with decorators pass on the
  three targets; programs without decorators compile to the same bytes; no second way to make a built-in function.

`Symbol.metadata` is part of no edition, so js2 does not define it. `context.metadata` is an object once the program
defines `Symbol.metadata`, as TypeScript's output has it, else `undefined`.

## Result

2026-12-27: the 805 programs of `scripts/prepared-byte-identity.mts` compile to the same bytes as on main 355fd64f3. The
answers equal Node's on TypeScript's down-level output (`tests/issue-10131-decorator-context.test.ts`).

A review with fresh context found that the static private methods of a class stayed with the original where a decorator
answered another class (now a slot of its own in the record, `keepDecoratedClass`), that an optional or generic property
name was not seen as one, and copies of helpers, now `src/ir/dynamic/value-tests.ts` and `coerceIrValueToExternref`.

What stays: an option for TypeScript's older decorators, with decorators of parameters. A decorated auto-accessor whose
key is computed or whose value is an unnamed function is refused by name (`auto-accessor-text.ts`). A class's name inside a decorator
that runs before the class exists reads `undefined` (#7842).
