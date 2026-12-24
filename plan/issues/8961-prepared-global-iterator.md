---
id: 8961
title: "IR Prepared: the global name Iterator"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: Iterator
goal: ir-full-coverage
sprint: current
depends_on: [8806, 8885, 8957]
related: [8358, 8361, 8371, 8397, 8738, 8805]
---

# #8961 — the global name `Iterator`

## Problem (measured)

On main (a31fe50bea, Prepared path, standalone) `Iterator` as a value or a class to extend is a compile error
(`identifier "Iterator" is not in scope`), and `globalThis["Iterator"]` aborts at run time. %Iterator% itself is there
since #8358 and #8397, but only as `%IteratorPrototype%.constructor`. Node's and Deno's `primordials.js` read
`globalThis[name]` for a list of names with `Iterator` in it, and stop there. test262 does not show the gap, because its
runner declares an `Iterator` of its own (#8738).

## Implementation Plan

- `builtin-prototype-keys.ts`: `Iterator` is a realm constructor of a family of its own, `iterator`. The bare read, the
  member read, the read by a computed name and the global object's own key follow from that table.
- `native-realm-requirements.ts`: the family holds what every iterator family brings (`ITERATOR_BASE`).
- `dynamic-realm-construction.ts`: its call and `new` are the TypeError of `dynamic-iterator-constructor.ts`;
  `dynamic-builtin-construction.ts` serves `Reflect.construct` and `super(…)` with the %Iterator% case it has.
- `source-plain-objects.ts`: naming it holds iterators and reaches the constructor. Both facts move into one function,
  `iteratorReach`.
- `builtin-global-binding.ts`: the lib types `Iterator` as an interface only. A read without a symbol outside a `with`
  body, whose name no source binds, is the built-in. The lib is left alone: it is shared with the ordinary pipeline.

Gaps that the change or Node's file reaches:

- A list of own keys that leads to %GeneratorFunction% (`Reflect.ownKeys(%IteratorPrototype%)`) threw out of the compile
  where the program held no %Function%, its [[Prototype]].
- A type position (`implements Iterator<number>`) counted as a read of the global and made the program hold its realm
  family, for `Map` too. It no longer does.
- A lazy helper copied under a name of the program's own (`primordials.IteratorPrototypeDrop`) was not held; #8805 did
  that for the other methods.

**Correctness:** every way to read it answers %Iterator%; a binding of the program's own still hides it; a program that
does not name it keeps its bytes. **Quality:** no second %Iterator% case, no test of the name `Iterator` outside the
tables but the one the missing symbol needs.

Not here, all as on main for `%IteratorPrototype%` or for `Map`: `Object.getOwnPropertyNames(Iterator.prototype)`, a strict
write to `Iterator.prototype.constructor`, `toArray().join()` in a program without an array literal, and
`globalThis.Iterator` in a module abort; `Iterator` in a `with` body, `Iterator = …` and `delete globalThis.Iterator` stay refused; the runner's own
declaration (#8738).

## Result

232 test262 files (Iterator, Reflect.ownKeys, the global object), Prepared path: every verdict equal to main plus #8957.
A fresh-context review of about 105 programs found no wrong answer; its findings are fixed or listed above.
