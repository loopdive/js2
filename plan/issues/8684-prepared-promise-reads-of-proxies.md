---
id: 8684
title: "IR path: the Promise built-ins read a proxy by its get trap"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-j
depends_on: [8541, 8602]
related: [8040, 8091, 8096, 8415]
---

# IR path: the Promise built-ins read a proxy by its get trap

## Problem

`Promise.resolve(1).then(() => new Proxy({}, {}))` aborts at run time on the Prepared path. Resolving a promise with an
object reads its `then` (§27.2.1.3.2 step 9). The resolve function does that with `js.object.get`, the realm's [[Get]]
of an ordinary object, which knows no traps and is unreachable for a proxy.

Found through `built-ins/Array/fromAsync/mapfn-result-awaited-once-per-iteration`, whose mapper answers a proxy of a
thenable (Session M, 2026-12-23).

**Measured, 2026-12-23** (standalone, Prepared, the small programs of the test below, each against node):

| Program | main 4d55a254a3 | this PR's base a5d2dd89b0 (PR 8584) |
| --- | --- | --- |
| a job or an executor resolves with a proxy: without `then`, of a thenable, with a `get` trap, with one that throws, of a promise | abort | abort |
| `Promise.prototype.catch` on a proxy | not run | abort |
| a thenable whose `then` is a proxy of a function | abort | agrees |
| a thenable without a proxy (control) | agrees | agrees |

## Implementation Plan

- **Where.** The Promise family's five reads by name (`then` in the resolve function and in Invoke, `constructor` in
  SpeciesConstructor and PromiseResolve, `resolve` in the combinators) and SpeciesConstructor's read of `@@species`:
  `src/ir/program/dynamic-promise.ts`, `dynamic-promise-capability.ts`, `dynamic-promise-statics.ts`.
- **What it reuses.** `getNamedOf` and `objectOperation` of `dynamic-object-operations.ts` (issue 8541), which the Array
  algorithms use: the realm's body where the value is known to be no proxy, else the program's one shared function.
- **What goes away.** The family no longer uses `getNamed`, so it has one way to read a property.

- **A proxy that is constructed.** Read this way, `constructor` and `@@species` can answer a proxy, which the capability
  and ArrayBuffer's `slice` then construct. The proxy arm of `new` (`constructThroughProxies`) moves from
  `dynamic-value-legalization.ts` to `dynamic-proxy-invocation.ts`; `constructAnyOr` there is Construct of any callee, for
  both.

SpeciesConstructor also serves RegExp's `@@split`, which constructs no species; a proxy is the same abort by name there.

**Not here:**

- a proxy without a `construct` trap around a built-in constructor, `new Proxy(Promise, {})` included: its [[Construct]]
  stays the abort by name of issue 8602;
- the species of a TypedArray that is a proxy, a wrong TypeError before and after (issue 8708);
- `finally` with a species that is no constructor, which misses its TypeError with and without a proxy (issue 8707);
- a proxy as the `items` of a `from` or as an iterator (issue 8687), and elements defined on a proxy (issue 8690).

### Acceptance criteria

- The programs of `tests/issue-8684-ir-promise-proxies.test.ts` print what node prints, the order of trap calls included.
- A program that holds no proxy compiles to the same bytes.
- No test262 file of `built-ins/Promise` is lost.
- Quality: no proxy test in the Promise modules, no read by name that bypasses `getNamedOf`.

## Result (2026-12-23)

Gained: `Promise/prototype/finally/this-value-proxy.js`.


Measured with issues 8684, 8687 and 8690 together against a5d2dd89b0 (PR 8584), standalone, Prepared path:

- The 805 proving programs give the same bytes.
- 1,505 test262 files (`Promise`, `Proxy`, `Array/{from,of}`, `TypedArrayConstructors/{from,of}`, `ArrayBuffer/slice`,
  `RegExp/Symbol.split`, `Map`, `Set`, `for-of` without its folders), one run per side: 1,039 → 1,046 pass. Four files are
  gained by these issues, none is lost. The other differences are files at the time limit, 60 before and 54 after; the
  three that passed only before pass on both sides when run alone.
