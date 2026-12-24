---
id: 8791
title: "Prepared: `%IteratorPrototype%[Symbol.dispose]` reads undefined instead of a function or an abort"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
sprint: Backlog
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8751]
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

To be written before code. First find which rule answers `undefined` in the program above. Then choose between holding
the method (its algorithm calls `return` of the iterator) and an abort by name.

## Acceptance criteria

- The program above answers "function", or aborts and names the key.
- `%IteratorPrototype%` keeps its answers for the symbols it does have.
