---
id: 8547
title: "Reflect.ownKeys and Object.getOwnPropertyNames of the realm's built-ins on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: feature
area: ir
goal: node-compatibility
sprint: current
related: [4376, 8005, 8138, 8332]
assignee: "ttraenkler/node-compat"
---

# Own keys of the built-ins

Deno's and Node's `primordials.js` copy every built-in once at start:
`for (const key of Reflect.ownKeys(src)) { const desc = Reflect.getOwnPropertyDescriptor(src, key); … }`.
On the Prepared path that is a run-time abort for almost every built-in, because the realm holds only the members
the program names and does not know the rest.

## Implementation Plan

### Measurement

2026-12-22, main `7220feebbe`, one JS program per built-in, compared with Node 22:

- `Reflect.ownKeys(X)` for the 25 constructors and namespaces the catalog has a row for: 6 answer (`Object`, `Symbol`,
  two Error constructors, `Float64Array`, `Uint8Array`), 19 abort. Of the prototypes 6 answer.
- `Object.getOwnPropertyNames(Map)` answers 3 names where Node has 4: `groupBy` is missing. A wrong answer.
- The catalog lists nearly everything: compared with Node's own keys it lacks 26 members over 11 rows.

### Target structure

- `src/runtime/contracts/realm-catalog-rows.ts` (new): the row types and the row builders (`data`, `callable`, …), moved
  verbatim out of `native-realm-catalog.ts`, so that a second module can build rows.
- `src/runtime/contracts/realm-unlisted-members.ts` (new): the members the catalog's rows leave out, by owner. They stay
  apart because a key in a catalog row changes every program: a read of that name then may reach a built-in
  (`isRealmCatalogKey`). Each function is a function object whose call is the realm's named abort.
- `native-realm-catalog.ts`: `completeRow(id)`, next to `modelledRow`: the row with every own key and no
  `identityOnly`, or none where the list is not known to be complete.
- `native-realm-requirements.ts`: `reachCompleteRows`, which rows a program's own-key queries reach. A query of a named
  built-in reaches that one, `Reflect.ownKeys` of any other value every held row. Such a row is held complete with the
  value of each property. The kernel then needs no new case: a complete row is an ordinary object.
- `native-builtin-function-requests.ts`: `partialOwnKeyRows` no longer refuses a row that holds its complete list.
- `own-property-guards.ts`: in a program that spells `Reflect.ownKeys` (`ProgramObjects.listsOwnKeys`) the guard of a
  key the realm may lack aborts only where the realm does not store the key.

- `source-plain-objects.ts`: the source fact `listsOwnKeys`. It also admits the `symbol` family, because the list holds
  well-known symbols as values.
- `COMPLETE_ROW_VALUES` (catalog): the functions only a complete row holds. They get no intrinsic selector: a selector would
  put them into the families of programs that list nothing.
- `dynamic-object-statics.ts`: `"get" in descriptor` takes the run-time walk in such a program instead of refusing.

Reuse: the pinning of values, the named aborts, the partial-receiver test and the seeding are the existing ones.

### Specification and V8

The keys are those of ECMA-262 2026 with Annex B, strings before symbols (§10.1.11.1). The specification gives no order among
a built-in's own strings, so the tests compare sets. Newer members than the engine beside it has (`Map.prototype.getOrInsert`,
`Math.sumPrecise`, …) are listed. V8's own additions to `Error` (`captureStackTrace`, `stackTraceLimit`) were left
out here; #8804 lists them.

### Acceptance

- Correctness: for every built-in with a complete row, the key set equals the specification's (Node's plus the list above);
  every descriptor is readable; a program that then uses the built-in (`match`, date arithmetic, array methods) answers as
  before; a program without such a query keeps its bytes.
- Quality: no second list of a member the catalog already has, no key-specific branch in the kernel, no growth of
  `native-realm-catalog.ts`.

## Result

Measured 2026-12-22 on this branch (base `7220feebbe`), Prepared path, against Node 22.

- `Reflect.ownKeys` and the descriptors answer for every constructor, prototype and namespace with a catalog row,
  Function.prototype and Object.prototype included. The only differences to Node 22 are the newer specification members, and
  `Error`, which listed 3 keys where V8 has 6 (all 6 since #8804).
- A listed function without an algorithm (`Map.groupBy`, `RegExp.escape`, …) aborts when it is called, with "call through a
  value of a built-in the realm cannot call"; the text does not name the member.
- The setters of the legacy RegExp statics (`$1`, `lastMatch`, …) are undefined here, as the proposal says, and functions
  in V8.
- **Size:** `Reflect.ownKeys(x)` of a value the compiler cannot identify completes every held row, so such a program
  roughly doubles, also where it ran before: 80 to 162 kB for a small one, 103 to 187 kB for a class's own keys (review
  probes, 2026-12-22).
- `scripts/prepared-byte-identity.mts`, rows 0 to 805: identical to the base.
- `tests/issue-7739-identity-only-named-abort.test.ts` loses the two rows that asserted the abort this issue removes (own
  names of String.prototype and Array.prototype). Three more rows of its table were stale on the base already: two now
  compare with Node, the third asserts the abort's present place.
- `tests/issue-8138-ir-generator-function-constructor.test.ts` fails 4 rows on the base and the same 4 here; its row that
  asserted an abort for the own names of Date.prototype is removed, because they now answer. The four are marked `it.fails` (#8117). One of them is a wrong
  answer on the base that needs its own fix: `Function.isPrototypeOf(X)` is false for `class X extends GeneratorFunction`.

Still an abort by name, not a wrong answer:

- `Object.getOwnPropertyNames` of a value the compiler does not see as one built-in. That includes the spellings
  `RegExp.prototype` and `ArrayBuffer.prototype`, which are read as ordinary properties, and Function.prototype and
  Object.prototype. In a program that also spells `Reflect.ownKeys` the RegExp.prototype query answers.
- `Reflect.ownKeys(Reflect.getPrototypeOf({}))` in a program that does not name `Object`.
- `"get" in JSON`: a missing key of a complete built-in.
- Classes without a catalog row: `BigInt64Array`, `BigUint64Array`, `WeakRef`, `FinalizationRegistry`,
  `SharedArrayBuffer`, `Atomics`.

## Review

An adversarial review of 2026-12-22 (about 230 programs) found these.

1. *`Object` became immutable in a program that lists own keys*: `Object.freeze(Object)`, a define on it and a replaced
   `Object.keys` ran on main and aborted here. Fixed: the complete row is chosen after `%Object%`'s own case, which drops
   the fixed mark. Three tests.
2. *The test of the abort passed for any trap.* It now asks for the reason.
3. *"Aborts by name" was not true of a listed member.* Text corrected here and in `realm-unlisted-members.ts`.
4. *The size cost was not stated.* Added to "Result".
5. `%Proxy.prototype%`, which does not exist, is gone from the complete rows; the row of the #8138 test that this change
   makes stale is removed.
