---
id: 9096
title: "Node's util.inspect prints Map and Set iterators: a copy of an iterator where it is"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: node-builtins
goal: node-compatibility
sprint: current
parent: 9038
related: [8987, 9093]
---

# #9096 — `util.inspect(new Map().entries())`

## Problem

`util.inspect` and `console.table` ask `internalBinding("util").previewEntries` what a Map or Set iterator still holds.
Reading the iterator would move it on, and the language has no way to copy one, so js2's binding threw.

## Implementation Plan

- `dynamic-iterator-objects.ts`, beside the functions that make and advance an iterator object: `copyIterator`, a new one of
  the same object, index and kind. It uses only contracts that exist; `byKind` and `createIteratorObject` are reused.
- `dynamic-internal-slots.ts`: two more names for `__js2wasm_slot`, `iteratorCopy` and `iteratorKind`, in the table of the
  others.
- `runtime/bindings/util.js`: `previewEntries`, which reads the copy to its end.

**Not included, throws by name:** the entries of a `WeakMap` or `WeakSet` (`showHidden` only).

## Acceptance criteria

- `tests/issue-8987-internal-slots-for-node-library.test.ts`: the copy starts where the original is, also after the Map
  changed; the original does not move; an exhausted iterator has an exhausted copy.
- `tests/issue-8802-node-lib-modules.test.ts`: `previewEntries` answers as Node 24's binding.
- Programs that do not ask for the two slots compile to the same bytes.
- Quality: no new contract, and no second copy of the dispatch over kinds.

## Review

2026-12-24, a reviewer with fresh context: no wrong answer that `util.inspect` or `console.table` can reach. Fixed after it:
the test of the family that the sibling arms have, the count of arguments as Node's C++ asks it, and a branch for Maps and
Sets that no file of Node reaches. Kept: the binding reads the copy with the language's own `next` and `flat`, as its
siblings do, so a program that replaces those changes what is printed.
