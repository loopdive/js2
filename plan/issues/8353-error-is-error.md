---
id: 8353
title: "Error.isError on the Prepared path"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8168, 8331]
assignee: "ttraenkler/sendev-builtins"
---

# Error.isError

ES2026 §20.5.2.1: `Error.isError(arg)` answers whether `arg` is an object with an [[ErrorData]] internal slot. The
realm's `%Error%` has no such property, so `Error.isError` reads `undefined` and its call throws a TypeError.

## Implementation Plan

### Measurement

Standalone, `TEST262_COMPILER_PATH=ir`, CI settings, run on 2026-12-21 at main `3a2742efed`, the 12 files of
`test/built-ins/Error/isError`: 0 pass.

| First failure | Files |
| --- | --- |
| uncaught TypeError: `Error.isError` is `undefined` | 5 |
| compile error: identifier `SuppressedError` is not in scope | 3 |
| compile error: BigInt literal | 1 |
| compile error: `__proto__` in an object literal (`ordinary descriptor key/prototype requires an explicit evaluated plan`) | 1 |
| compile error: class extends `Error` (#8167) | 1 |
| run-time abort: `$262.createRealm` | 1 |

### Target structure

The static follows `ArrayBuffer.isView` (#8168), the one other static that only tests a brand:

- `src/runtime/contracts/native-realm-catalog.ts`: a `Method` row on `%Error%` (own property {writable, !enumerable,
  configurable}, length 1, native), held on its own, and its selector appended.
- `src/runtime/contracts/realm-error-family.ts` (new, in the shape of `realm-buffer-family.ts`): the Error family's
  names move out of the catalog, which is at its size budget, and `ERROR_IS_ERROR` joins them. The catalog re-exports
  the module, so no importer changes.
- `src/ir/program/builtin-method-algorithms.ts`: `isError = argumentBranded(REALM_BRAND.error)`, next to `isArray` and
  `isView`, which are the same helper with another brand. No new algorithm.
- `src/ir/program/dynamic-prototype-methods.ts`: one identity rung where the program holds the Error family.
- `src/ir/program/native-realm-requirements.ts`: the Error family lists the row as a member and pins it where a key of
  the program names it (`verifyProperty(Error, "isError", …)` reads it by a string key).

### Correctness criteria

- `true` for an object any Error constructor of the realm made, a caught realm error included; `false` for every
  primitive, a missing argument, a constructor, an ordinary object whose prototype is `Error.prototype`.
- `Error.isError` has `length` 1, `name` "isError", is not a constructor, and its property is {writable: true,
  enumerable: false, configurable: true}.
- A program that neither spells `isError` as any key nor asks a constructor for its own property names compiles to the
  same bytes as before; one that asks (`Object.getOwnPropertyNames(Error)`) now gets `isError` in the list. The key
  need not be read off `Error`: `var o = { isError: f }` beside one `new Error` holds the function too (822 bytes, the
  review's measurement).

### Limits

Both are how the sibling static `ArrayBuffer.isView` behaves, and both were found by the review:

- A program that reaches `isError` only through a computed key (`Error[k]`) aborts at run time, where main answered
  `undefined`: the realm does not hold the function, and says so instead of answering a miss.
- `delete Error.isError; "isError" in Error` aborts at run time.

### Quality criteria

- No new helper: the algorithm is the existing `argumentBranded` with the error brand.
- The rung, the catalog row and the selector sit next to `ArrayBuffer.isView`'s, in the same shape.

### Out of scope, reported to the lead

`SuppressedError` is not a catalog row in the shape of the other Error constructors: it has its own construction
algorithm (`error`, `suppressed`, `message`) and is listed in the provided-global and ambient tables. The three files
stop at the read of the identifier inside `if (typeof SuppressedError !== 'undefined')`.

### Tests

`tests/issue-8353-error-is-error.test.ts`, compiled on the Prepared path.

## Result

Same run settings, 2026-12-21, the 12 files:

| Tree | Pass |
| --- | --- |
| main `3a2742efed` | 0 |
| this branch merged with main `48387b697f` | 5 |

The five are `is-a-constructor.js`, `name.js`, `primitives.js`, `prop-desc.js` and `symbols.js`: every file whose first
failure was the missing property. In the run of the 12 on the merged tree `prop-desc.js` hit the 10 s compile timeout
(load average 17 on 4 cores); it passed before the merge and again in the sample run below on the merged build.

Still failing, each at the refusal measured before the change: 3 `SuppressedError`, 1 BigInt literal, 1 `__proto__`
in an object literal, 1 class extends `Error`, 1 `$262.createRealm`.

No regression in a sample: 34 files of `built-ins/Error` and `Object/getOwnPropertyNames`, 29 pass on this branch;
the 5 others fail the same way with the changed files put back to main's.

Bytes: of nine probe programs that use errors without naming `isError`, seven compile to the same bytes as on main.
The two that differ call `Object.getOwnPropertyNames` on an Error constructor, which now holds the new function
object (+131 bytes).
