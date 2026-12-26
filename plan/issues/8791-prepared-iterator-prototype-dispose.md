---
id: 8791
title: "Prepared: `%IteratorPrototype%[Symbol.dispose]` reads undefined instead of a function or an abort"
status: done
completed: 2026-12-26
created: 2026-12-23
updated: 2026-12-26
priority: medium
sprint: Backlog
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
loc-budget-allow:
  # 2026-12-26: the two rows of the catalog, their ids and owners; the arms beside them became one helper.
  - src/runtime/contracts/native-realm-catalog.ts
related: [8751, 2661, 8565, 8591]
---

# #8791 — a silent `undefined` for `%IteratorPrototype%[Symbol.dispose]`

## Problem

```js
const p = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
typeof p[Symbol.dispose]; // "function" in node 24.24
```

The Prepared path answers "undefined", on main and with #8751 (Session N found it in the review of f05724b472; run again
on 2026-12-23). The realm does not hold the method, so the read must find the method or abort by name.

#8751 listed the key as an exception, and #8804 names it in `realm-unlisted-members.ts` instead. Either is meant to keep
such a read an abort. It does not take effect here. Session N's guess, not checked: the program does not mark `%IteratorPrototype%` as partly held.

## Implementation Plan

Measured on 2026-12-26, main 78d0fbc507: a program that reads the key ends at `the realm does not hold
%IteratorPrototype%[Symbol.dispose]`, and so does `using it = generator()`, whose disposal reads it. The 15 files of
`built-ins/Iterator/prototype/Symbol.dispose` and `built-ins/AsyncIteratorPrototype/Symbol.asyncDispose` fail.

Hold both methods where the source spells the key, as Function.prototype's `@@hasInstance`, the `@@unscopables` object and
Date.prototype's `@@toPrimitive` are held (`SPELLED_SYMBOL_KEYED_VALUES`), so that no other program carries them.

- `src/runtime/contracts/native-realm-catalog.ts`: two rows. `dateToPrimitiveRow` becomes `symbolKeyedRow`, one builder
  for the three of them.
- `src/ir/program/iterator-disposers.ts` (new): the two algorithms over the Promise helpers. The read of a named method
  off any value leaves `invokeThen` as `getNamedV`, which both use.
- `src/ir/objects/source-plain-objects.ts`: `using`, `await using` and a DisposableStack read the disposal symbols without
  spelling them; the disposer calls the `return` of an iterator, a built-in reached as a value. What reads such a symbol
  moves into its own module, `well-known-symbol-reads.ts`.
- `src/ir/program/native-realm-requirements.ts`: the spelled values as one group instead of `@@hasInstance` alone.
- `src/ir/program/dynamic-prototype-methods.ts`: one table from such a value to its algorithm instead of an arm for each.

Quality criterion: no list of the spelled values besides `SPELLED_SYMBOL_KEYED_VALUES` and its table of owners.

## Acceptance criteria

- The program above answers "function".
- The 15 test262 files pass, and `using` closes a generator.
- A program that names no disposal symbol keeps its size.

## Result

- The 15 files pass. This closes [#2661](2661-asynciteratorprototype-symbol-asyncdispose.md) too, the same method in the
  backlog of the old path.
- 376 files of `using`, `await using`, the disposable stacks, %IteratorPrototype% and both generator prototypes on the IR
  path: 369 passed; one more passes since `return` is called without arguments, as the current specification has it (node 25
  still passes `undefined`). The other six are `using` at the top level of a module, refused by name as before.
- Twelve programs without a disposal symbol: the same sizes as on main.

## Review

A review with fresh context ran 20 programs and found no wrong answer. Its six findings on structure are fixed: comments
that no longer held, `getNamedV` beside `getV`, one table for the rungs, one helper for the catalog's arms, one
classification of each node, and a name that named only one of the two methods.
