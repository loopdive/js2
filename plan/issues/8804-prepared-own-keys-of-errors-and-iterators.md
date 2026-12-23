---
id: 8804
title: "Reflect.ownKeys of Error, the iterator prototypes and the generator function's prototypes on the Prepared path"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir
goal: node-compatibility
sprint: current
related: [4376, 8353, 8547, 8686, 8751, 8791]
assignee: "ttraenkler/ownkeys2"
---

# Own keys of Error, the iterator prototypes and the generator's

`primordials.js` of Deno and Node copies `Error` with its subclasses, `%ArrayIteratorPrototype%`, `%SetIteratorPrototype%`,
`%MapIteratorPrototype%`, `%StringIteratorPrototype%` and the generator function's two prototypes with the loops #8547
made run for the other built-ins. These objects were left.

## Implementation Plan

### Measurement

2026-12-23, main `00ae084be9`, one program per object that lists `Reflect.ownKeys(x)` with each descriptor, against Node 22:

- `Error` aborts through a function parameter. Spelled (`Reflect.ownKeys(Error)`) it lists three keys and silently
  leaves out `isError`, `captureStackTrace` and `stackTraceLimit`.
- The four iterator prototypes, `%IteratorPrototype%`, `%GeneratorPrototype%` and `%GeneratorFunction.prototype%` abort.
- The native errors, all error prototypes and `%GeneratorFunction%` already answer: their rows were never partial.

### Target structure

All of it is data in `src/runtime/contracts/realm-unlisted-members.ts`, the module #8547 made for it. The kernel, the realm
requirements and the catalog do not change.

- `COMPLETE_ROW_IDS` takes the eight rows.
- `MEMBERS` takes what their catalog rows lack: `%IteratorPrototype%[@@dispose]` (ES2026) and V8's two additions to `Error`.

### Acceptance

- Correctness: key sets and descriptors equal Node's in a fresh realm; Deno's copy loops run over these objects; a program
  without an own-key query keeps its bytes.
- Quality: no change outside the data module and no new kernel case.

## Unmodelled members

- **`Error.captureStackTrace` and `Error.stackTraceLimit` are listed.** #8547 left them out because the specification has
  no such property. Then the primordials silently lack `ErrorCaptureStackTrace`, and a call of it is a TypeError that no
  engine raises. Now the first is a function whose call is the realm's named abort, the second the number 10, V8's default,
  without effect, since the realm records no frames. A spelled read (`Error.captureStackTrace`) is refused as before, a
  computed one (`Error[key]`) aborts by name (`V8_ERROR_KEYS`).
- `stackTraceLimit` is enumerable, as in V8. So in a program that lists Error's own keys, `Object.keys(Error)` is
  `["stackTraceLimit"]`, Node's answer, not `[]`. The test of #8353 that expected `[]` is changed.
- `Error.prepareStackTrace` is not listed: Node's start-up adds it; a fresh V8 realm has none.
- `%IteratorPrototype%`'s helpers, accessors and `@@dispose` are listed, and a call of one aborts by name.
- In a program that names `stack`, `Error.prototype` lists the accessor of #8686, which V8 does not have there.

## Result

Measured 2026-12-23 on this branch, base `00ae084be9`.

- Every object above answers, on Node 22 and Node 24. Deno's `copyPropsRenamed` and `copyPrototype`, taken from the fixture,
  run over the eight Error constructors and over the abstract intrinsics but the async generator (PR 8433).
- **Order.** Strings come before symbols. Among strings the iterator prototypes and the generator's objects have Node's order.
  `Error` (`isError` first), the error prototypes (`message` before `name`, the specification's order) and
  `%IteratorPrototype%` do not; the specification fixes none.
- `scripts/prepared-byte-identity.mts`, all 805 rows: identical to the base.
- test262 on the Prepared path (`prepared-census.mts --harness real`): the 918 files that name an own-key function beside errors,
  iterators or generators, or test those objects. Head: 307 pass, 597 fail, 14 refused. The base ran on the 597 and on the
  20 passing files that list keys: the same verdict for each, so none is lost and none of those is gained.
- **Size.** A small program that lists the keys of a value the compiler cannot identify grows by 0.5 to 1 kB where it
  holds the Error family (179.1 to 180.2 kB).
- **Refactoring.** `intrinsicOf` in the test of #8547 now reads a fresh realm, so one table serves every row. The source change
  is data in an existing table; there was nothing to fold.

Still open:

- `instanceof` aborts ("an object's @@hasInstance, which the realm does not honour") in a program whose own-key query
  reaches `Function.prototype`. That is so on the base too, for `Reflect.ownKeys(x)` of any such program. PR 8588 works on
  that method.
- `Object.getOwnPropertySymbols` and `getOwnPropertyNames` of a generator function's prototype abort in a program without
  `Reflect.ownKeys`, as #8547 states for values the compiler does not see as one built-in.
- PR 8709 lists `@@dispose` of `%IteratorPrototype%` as an exception (`NOWHERE_LISTED`); with this change the row names it
  and the exception can go. #8791 is answered only in programs that list own keys.
