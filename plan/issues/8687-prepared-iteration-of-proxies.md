---
id: 8687
title: "IR path: a proxy is iterated and read as an array-like by its traps"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-j
depends_on: [8541, 8602]
related: [8097, 8098, 8126, 8415, 8642, 8684]
---

# IR path: iteration of a proxy

## Problem

`for (var v of new Proxy([1, 2], {}))` and `Array.from(new Proxy({ length: 1, 0: 3 }, {}))` stop at run time on the
Prepared path ("call of a Proxy"). GetIterator dispatches on the kind of its operand and answers no proxy. An iterator,
or an iterator's result, that is a proxy reaches `js.object.get`, the realm's [[Get]] of an ordinary object, which is
unreachable for a proxy.

Issue 8541 left the iteration of a proxy out by name. `built-ins/Array/fromAsync/asyncitems-arraylike-promise` needs it
(its `items` is a proxy that records every read).

## Implementation Plan

- **Dispatch.** `byIterableKind` (`src/ir/program/dynamic-for-of.ts`) passes a proxy on to `symbolMethodOf`, which
  reads its `@@iterator` by `objectOperation` (issue 8541), once; `for await` reads `@@asyncIterator` there too. A missing one is the caller's array-like or TypeError
  arm, as for any object.
- **Its iterator.** `iterationByMethod` treats a proxy as an object without a realm brand, as it does a function:
  Array.prototype's `values` walks the indices, whose `length` and elements the shared array-like steps already read by
  trap; any other method but String.prototype's is called and runs by the protocol.
- **The protocol.** `next`, `return`, `throw`, `done` and `value` are read by `getNamedOf`
  (`dynamic-iterator-protocol.ts`, `dynamic-iterator-record.ts`). `0` and `1` of an entry of a Map or of
  `Object.fromEntries` are read by `getIndex`, which answers a proxy too (`dynamic-iterated-objects.ts`).
- **TypedArray constructors** (`dynamic-typed-array.ts`) send every object to `fromObject`; one that is no ordinary
  object has no brand to test.

**Not here,** each a stop by name as before:

- a method of Map.prototype, Set.prototype, a generator, an array iterator or %TypedArray%.prototype called on a proxy of
  such an object, which is a TypeError, in a program that does not hold that built-in;
- String.prototype's `@@iterator` as a proxy's method;
- the iteration of an ordinary object whose prototype is a proxy;
- `Array.fromAsync`, which is not on main: its open step takes the same dispatch once PR 8509 meets this.

An older fault that a proxy can show too: a hole in an array pattern (`var [, a] = o`) reads `value` of the iterator's
skipped result (#8810).

### Acceptance criteria

- The programs of `tests/issue-8687-ir-iterate-proxies.test.ts` print what node prints, the order of trap calls included.
- A program that holds no proxy compiles to the same bytes.
- No test262 file that names `Proxy` and iterates is lost.
- Quality: the read of `@@iterator` by trap is written once, in `symbolMethodOf`; elsewhere a proxy is an object as
  a function is (`IS_OBJECT`); no read by name in the protocol that bypasses `getNamedOf`.

## Result (2026-12-23)

`9df628b67f` against main `ff23559ea2`, standalone, Prepared path, one run per side:

- The 805 proving programs give the same bytes.
- 1,505 test262 files (`Promise`, `Proxy`, `Array/{from,of}`, `TypedArrayConstructors/{from,of}`, `ArrayBuffer/slice`,
  `RegExp/Symbol.split`, `Map`, `Set`, `for-of` without its folders): 1,229 → 1,231 pass. Gained:
  `for-of/iterator-as-proxy.js` and `for-of/iterator-next-result-type.js`. No other file changes its status or message.

## Merge with main (2026-12-24)

Main had moved the reads of a Map's entry to `getIndex`, which goes through a proxy's traps: main's version is kept and
this change no longer touches `dynamic-iterated-objects.ts`. At the merge with 6be659ccc9 the 805 proving programs give
the same bytes as main. test262 was not run again.
