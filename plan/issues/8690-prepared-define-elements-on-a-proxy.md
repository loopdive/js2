---
id: 8690
title: "IR path: Array.from and Array.of define their elements on a proxy by its trap"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-j
depends_on: [8541, 8602, 8684]
related: [8083, 8166, 8415, 8559]
---

# IR path: elements defined on a proxy

## Problem

`Array.from.call(C, items)` and `Array.of.call(C, …)` stop at run time on the Prepared path where `C` answers a proxy
("Array.from or Array.of constructing a Proxy"). The elements are CreateDataPropertyOrThrow on the constructed object,
which for a proxy is its `defineProperty` trap; the two methods only knew the realm's define of an ordinary object, so
issue 8083 made a proxy an abort. `built-ins/Array/fromAsync/this-constructor-operations` needs it: `Array.fromAsync` (PR 8509)
constructs and defines by the same functions.

## Implementation Plan

- **One operation.** `createDataPropertyOrThrow` in `src/ir/program/dynamic-object-statics.ts`: the realm's
  `define-data` for an object that is no proxy, else the proxy's [[DefineOwnProperty]] with a descriptor object of the
  four fields that inherits nothing, whose `false` answer is the TypeError.
- **What it reuses.** The proxy arm of `Object.defineProperty` (`proxyStatic`) already runs the internal method and
  turns `false` into the TypeError. It becomes `defineOnProxy`, used by both.
- **A constructor that is a proxy.** `Array.from.call(new Proxy(C, {}), …)` silently made an Array. `created` takes
  the proxy's arm of `new` (`constructAnyOr`, issue 8684), whose answer for a proxy of no constructor is the
  Array.
- **What goes away.** The abort and its kind split in `created` (`dynamic-array-from.ts`), and `defineAt`.

**Not here:** the species of an Array or TypedArray that is a proxy (issue 8460); `length` set on
a proxy without a `set` trap, whose target gets a write with the proxy as receiver (issue 8559, PR 8568): it stops by
name as `proxy.length = 1` does.

Two programs that ran before, without asking the proxy, stop by name now: `Array.of.call(new Proxy(Array, {}), 1, 2)`
(a proxy without a `construct` trap around a built-in constructor) and `Array.of.call(new Proxy(N, {}), 1)` in a program
that reads `new.target`. The first gave node's answer by luck; for the second the construction was a wrong one.

### Acceptance criteria

- The programs of `tests/issue-8690-ir-define-on-proxies.test.ts` print what node prints, the order of trap calls included.
- A program that holds no proxy compiles to the same bytes.
- No test262 file of `built-ins/Array/{from,of}` is lost.
- Quality: one place defines a data property on an object that may be a proxy (`defineIndex` stays for objects known to
  be none, the result of a species included, which stops by name); no abort for a proxy in `Array.from`.

## Result (2026-12-23)

Gained: `Array/of/return-abrupt-from-data-property-using-proxy.js`.


Measured with issues 8684, 8687 and 8690 together against a5d2dd89b0 (PR 8584), standalone, Prepared path:

- The 805 proving programs give the same bytes.
- 1,505 test262 files (`Promise`, `Proxy`, `Array/{from,of}`, `TypedArrayConstructors/{from,of}`, `ArrayBuffer/slice`,
  `RegExp/Symbol.split`, `Map`, `Set`, `for-of` without its folders), one run per side: 1,039 → 1,046 pass. Four files are
  gained by these issues, none is lost. The other differences are files at the time limit, 60 before and 54 after; the
  three that passed only before pass on both sides when run alone.
