---
id: 8365
title: "Prepared: SharedArrayBuffer beside ArrayBuffer, and views over it (ES2017)"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: shared-array-buffer
es_edition: ES2017
goal: ir-full-coverage
related: [674, 1354, 7011, 7932, 7978, 8070, 8168, 8362, 8419, 8510]
assignee: "ttraenkler/session-f"
loc-budget-allow:
  # 2026-12-22: +12 lines: the SharedArrayBuffer rows, its brand bit and its selectors belong in the one catalog table.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8365 — SharedArrayBuffer on the Prepared path

## Problem

The realm of the Prepared path has no `SharedArrayBuffer` and no `Atomics`: a program that reads either name stops at
the compile error for an unheld global. On main eb67fb97 (2026-12-22, test262 b363f29d3c43), 342 ES2017 files use one
of the two names (classified by `scripts/test262-edition-scope.ts`):

| Files | Group |
| --- | --- |
| 209 | `built-ins/Atomics/**`, of which 42 need `$262.agent` |
| 62 | `built-ins/SharedArrayBuffer/**` |
| 71 | DataView, TypedArrays and ArrayBuffer over a shared buffer (`-sab.js`, `buffer-arg/`) |

None of the 342 needs BigInt; the 90 `bigint` files are ES2020.

This issue is the object and its views. Atomics is its own issue on top.

## Implementation Plan

### Decision: a family of its own on the buffers' carrier

A SharedArrayBuffer is the carrier an ArrayBuffer already is (`realm-buffer-bodies.ts`: an ordinary object with the
bytes and a window), with a brand bit of its own. A view does not care which of the two it is on, so every body of
DataView and the TypedArrays stays as it is; only the test "is this a buffer" admits a second brand.

The realm holds it as a family `sharedBuffer`, beside `buffer`, which it brings with it (as `typedArray` does). A
program that does not name `SharedArrayBuffer` keeps its module byte for byte.

### Threads

A GC array cannot be shared between threads, so this object is shared by name only: one agent, as every program of
the Prepared path has. #8510 (threads on linear memory) is about loops the program does not see and does not touch
this object. If a later backend gives a shared buffer linear memory, the change is in the carrier's `[[ArrayBufferData]]`
and the bodies that read it (`readBits`, `writeBits`), not in the IR.

### Structure

| Module | Change |
| --- | --- |
| `realm-buffer-family.ts` | `SHARED_BUFFER_CONSTRUCTORS`, its accessor `byteLength`, its row ids; each constructor's creation contract, in one table |
| `native-realm-catalog.ts` | one `bufferRows` call, the brand bit, the `slice` member, selectors appended at the end |
| `realm-species.ts` | `SharedArrayBuffer` has a `get [Symbol.species]` |
| `realm-buffer-bodies.ts` | the ArrayBuffer creation body takes which of the two it allocates |
| `native-realm-buffers.ts` | reserves and fills the shared rows where the realm holds them |
| `native-realm-requirements.ts` | the family entry of the buffers becomes a function of its constructors, used twice |
| `dynamic-buffer.ts`, `dynamic-buffer-slice.ts` | `new` and `slice` take the byte buffer they serve (brand, creation contract, name) from one table |
| `dynamic-buffer.ts`, `dynamic-typed-array.ts` | "is this a buffer" asks one function, which adds the shared brand where the program holds the family |
| `builtin-prototype-keys.ts`, `source-plain-objects.ts` | the family `sharedBuffer`, which brings `buffer` |
| `dynamic-object-tag.ts`, `dynamic-prototype-methods.ts`, `dynamic-realm-construction.ts`, `realm-static-call.ts` | the constructor's name beside `ArrayBuffer`'s in the tables that list the constructors |
| `manifest.ts`, `ordinary-object-callables.ts`, `native-realm.ts` | the new contract, its signature and its binding |

No new module, no copy of a body. The growable form (`maxByteLength`, `grow`, `growable`; ES2024) is not part of this:
`grow` is absent, as `ArrayBuffer.prototype.resize` is, and the two accessors are listed as not modelled.

### Acceptance criteria

- Correctness: the files under `built-ins/SharedArrayBuffer/` of ES2017 and the `-sab` files of DataView and the
  TypedArrays pass, or the file and its other blocker are named below. No file of the ES2017 list that passes today fails.
- Agreement with node: `tests/issue-8365-prepared-shared-array-buffer.test.ts` compares creation, `byteLength`, `slice`
  with a species, the TypeErrors of a wrong receiver both ways, and views over a shared buffer.
- Quality: no body and no lowering arm exists twice for the two buffers; a program without `SharedArrayBuffer` compiles
  to the same bytes as on main.

## Result

2026-12-22, commit 387d30a5 (main acd4c561 with this change), official runner, `TEST262_COMPILER_PATH=ir`, standalone,
test262 b363f29d3c43. The 133 ES2017 files outside `built-ins/Atomics/`:

| | main eb67fb97 | this change |
| --- | --- | --- |
| pass | 0 | 122 |
| fail | 133 | 11 |

The run used 2 workers and a compile limit of 90 s. A file with the harness's `testTypedArray.js` takes 10 to 20 s to
compile on this machine, with an ArrayBuffer as with a shared one; two of the four `TypedArray/prototype/set` files take
31 s, ran past the default limit of 30 s under load and pass on their own.

The 11 that do not pass:

| Files | Blocker |
| --- | --- |
| 6 | `Reflect.construct` of a buffer constructor with another `newTarget` (`DataView/custom-proto-access-throws-sab.js`, `DataView/custom-proto-if-not-object-fallbacks-to-default-prototype-sab.js`, `DataView/custom-proto-if-object-is-used-sab.js`, `SharedArrayBuffer/prototype-from-newtarget.js`, `newtarget-prototype-is-not-object.js`, `data-allocation-after-object-creation.js`), and their ArrayBuffer and DataView siblings alike |
| 3 | a second realm (`$262.createRealm`; `proto-from-ctor-realm*.js`) |

Byte identity: `scripts/prepared-byte-identity.mts` over its 805 programs answers the same on main 66092419 and on this
branch merged with it. The 209 Atomics files stop at the missing `Atomics` still (#8540).

Not modelled, and a run-time abort as before: a `slice` whose species is the other buffer's constructor
(`shared.constructor = ArrayBuffer`), where the specification throws the TypeError of a wrong result. The realm aborts
alike on `Map` or `Array` as an ArrayBuffer's species, for it constructs few built-ins through a value.

**Merge with main 073e74bd (2026-12-22).** Issue 8441 landed, so `class extends SharedArrayBuffer` works: its two files pass.
An options argument that is no object is ignored, as main now does for `ArrayBuffer`. Run again after the merge: 133 files that
name the shared buffer (without Atomics), 123 pass; the other 10 are the nine of the table above and
`TypedArray/prototype/set/typedarray-arg-set-values-diff-buffer-same-type-sab.js`, one of four `set` files whose compile takes
about 20 s and runs into the limit now and then, before this merge too.
