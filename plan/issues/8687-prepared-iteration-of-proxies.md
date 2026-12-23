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
  (`dynamic-iterator-protocol.ts`, `dynamic-iterator-record.ts`), and so are `0` and `1` of a Map's entry
  (`dynamic-collections.ts`).
- **TypedArray constructors** (`dynamic-typed-array.ts`) send every object to `fromObject`; one that is no ordinary
  object has no brand to test.

**Not here,** each a stop by name as before:

- a method of Map.prototype, Set.prototype, a generator, an array iterator or %TypedArray%.prototype called on a proxy of
  such an object, which is a TypeError;
- String.prototype's `@@iterator` as a proxy's method, and a TypedArray constructor on a proxy of an ArrayBuffer;
- `Array.fromAsync`, which is not on main: its open step takes the same dispatch once PR 8509 meets this.

Two older faults that a proxy can now show, both of a hole in an array pattern (`var [, a] = o`), for other objects as
well: an array's element is not read, and `value` of an iterator's skipped result is (#8810).

### Acceptance criteria

- The programs of `tests/issue-8687-ir-iterate-proxies.test.ts` print what node prints, the order of trap calls included.
- A program that holds no proxy compiles to the same bytes.
- No test262 file that names `Proxy` and iterates is lost.
- Quality: the read of `@@iterator` by trap is written once, in `symbolMethodOf`; elsewhere a proxy is an object as
  a function is (`IS_OBJECT`); no read by name in the protocol that bypasses `getNamedOf`.

## Result (2026-12-23)

Gained: `for-of/iterator-as-proxy.js` and `for-of/iterator-next-result-type.js`.


Measured with issues 8684, 8687 and 8690 together against a5d2dd89b0 (PR 8584), standalone, Prepared path:

- The 805 proving programs give the same bytes.
- 1,505 test262 files (`Promise`, `Proxy`, `Array/{from,of}`, `TypedArrayConstructors/{from,of}`, `ArrayBuffer/slice`,
  `RegExp/Symbol.split`, `Map`, `Set`, `for-of` without its folders), one run per side: 1,039 → 1,046 pass. Four files are
  gained by these issues, none is lost. The other differences are files at the time limit, 60 before and 54 after; the
  three that passed only before pass on both sides when run alone.
