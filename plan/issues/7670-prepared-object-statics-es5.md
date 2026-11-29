---
id: 7670
title: "Prepared path: the remaining ES5 `Object` statics (extensibility, seal/freeze, `keys`, `getPrototypeOf`)"
status: done
completed: 2026-11-29
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: [7580]
related: [7580, 7668, 7557]
---

# #7670 — the remaining ES5 `Object` statics on the Prepared path

Slice S7 of #7668 (gap i of "The dynamic floor first").

## Problem

About 208 ES5 test262 files first stop at `Object.<name> is not reachable on this path yet (#7350 B3bc)`:
`preventExtensions` ~51, `isExtensible` ~31, `keys` ~31, `isFrozen` ~28, `getPrototypeOf` ~24, `isSealed` ~23,
`freeze` ~20 (a 3,437-file sample of main `4726d385`). `Object.getOwnPropertyNames` is held as a value since #7580 but
its call is the run-time abort.

## Implementation Plan

### What the realm already has (reused, not rebuilt)

- An ordinary object's flags word carries `nonExtensible`; a property entry carries `writable`, `enumerable`,
  `configurable`, `accessor` (`ordinary-object-descriptor-common.ts`).
- The kernel's roles `preventExtensions`, `isExtensible`, `ownKeys` ([[OwnPropertyKeys]] order), `ownDescriptor`,
  `defineAttributes`, `deleteOwn` (honours `configurable`), and the descriptor pack's ValidateAndApplyPropertyDescriptor
  (rejects a new key on a non-extensible object, and every forbidden change of a non-configurable property).
- `eachOwnKey` (`own-key-walk-bodies.ts`): the one walk over an object's own keys with each key's attribute word,
  which ObjectDefineProperties and for-in already share.
- `js.object.set` (OrdinarySet), the one [[Set]] of the lane: it already answers `false` for a read-only property.
- #7580's mechanism for a static: a catalog row marked native, held as a value where named, `fixed` on `%Object%`
  (the kernel aborts every write that would replace one), the folded call (`realm-static-call.ts`) and the identity
  row of a call through the value (`objectStaticTest`).

### What changes, by module

| layer | module | change | reuses |
| --- | --- | --- | --- |
| catalog | `native-realm-catalog.ts` | the nine statics join `NATIVE_OBJECT_STATICS` (appended: selectors are positional); `HELD_OBJECT_STATICS` is that list | `fixed`, `identityOnly` |
| contracts | `manifest.ts`, `ordinary-object-callables.ts` | four contracts: `js.object.set-integrity(object, level)`, `js.object.test-integrity(object, level)`, `js.object.own-keys(object, selector)`, `js.object.prototype-of(object)` | the declaration table |
| runtime | new `object-integrity-bodies.ts` | SetIntegrityLevel and TestIntegrityLevel (§7.3.15-16, level 0 = extensibility alone) over ONE walk; EnumerableOwnProperties / GetOwnPropertyKeys into a realm array; OrdinaryGetPrototypeOf | `eachOwnKey`, the kernel roles above, the array create and the pack's define |
| runtime | `source-object-bodies.ts` | OrdinarySet's CreateDataProperty answers `false` on a non-extensible receiver, emitted only where the realm serves `set-integrity` | the one `js.object.set` |
| backend | `native-source-objects.ts` | four rows; the record helpers become one helper table (the index-key formatter joins) | `buildStringIndexKeyDefinition` |
| realm holds | `native-realm-requirements.ts` | `own-keys` brings the Array family, `prototype-of` the Object family | `HELD_FAMILIES`, `pinnedMembers` |
| IR statics | new `dynamic-object-integrity.ts` | one table row per static (contract, selector, what a primitive answers) and one parameterised arm; `dynamic-object-statics.ts` dispatches to it | `kindChain`, `unlessUnheldOwnKey`, `realmCall` |
| source fact | `source-plain-objects.ts` | a program that calls `keys` / `getOwnPropertyNames` may hold an array, one that calls `getPrototypeOf` the root | `realmFamilies` |
| front end | `realm-static-call.ts` | only the two per-static tables (`DESCRIPTOR_DEPTH`, `constantOwnKeys`) | — |

### The write check

A write may proceed where [[Set]], [[Delete]] and [[DefineOwnProperty]] say so, and those are the realm's three
functions every source write on this lane calls (`js.object.set`, `js.object.delete`, the define contracts). Seal and
freeze change the attributes of each own property, which the three already honour; the only state they did not know is
`nonExtensible` in OrdinarySet's last step, so that is the one new test, in the one function. No write path of the IR
gets a check of its own.

### ES5 or node

node (ES2015+): a non-object argument is returned by the three mutators, is not extensible, is sealed and frozen;
`keys` / `getOwnPropertyNames` / `getPrototypeOf` take ToObject (a TypeError for `undefined` and `null`). test262's
current files encode this. This slice implements node's rule.

### Acceptance

- Correctness: every static by name on every receiver the path has; every write path × {extensible, non-extensible,
  sealed, frozen} × {sloppy, strict}; key order as node. No wrong value, trap for a catchable throw, invalid Wasm or
  exception out of `compile()`.
- Cost: a program that calls none of the statics is byte-identical on the Prepared path; the ordinary pipeline is
  byte-identical.
- Code quality: one row per static in one table and one arm over it; the three mutators and three predicates share
  one walk; one non-extensible test, in OrdinarySet; no new file over 300 lines, no new function over 80;
  `src/ir/from-ast.ts` does not grow.

## Result (2026-11-29, branch `claude/7670-object-statics-es5`, base main `fd3d350646` with #7557 merged in)

**Built** as planned. Where it differs from the plan:

- **#7557 landed first.** The statics are rungs of its identity caller without a line of their own: a rung is made
  for every native static in `staticValues`, and `BUILTIN_RUNG_NAMES.statics` is `HELD_OBJECT_STATICS`. Added one
  guard there: a static that hands out an array or the root has a rung only where the program admits that family.
- **Selectors.** `NATIVE_VALUE_INTRINSICS` is positional and #7557 appended the Function family after the statics,
  so the eight new statics are a second list whose selectors follow it (caught by the byte comparison: the prelude
  kept its size and changed six bytes).
- **Errors.** V8 gives every error an own `stack` the realm lacks, so `getOwnPropertyNames`, `isSealed` and
  `isFrozen` of an error abort (`keys` and the three mutators do not depend on it and answer).
- **Built-in prototypes.** A walk over one would have to equal V8's own keys in V8's order, which the catalog does
  not record (`getOwnPropertyNames(Error.prototype)` answered another order). The first cut held every member of a
  prototype for these contracts (`COMPUTED_KEY_CONTRACTS`); that is removed. Instead `getOwnPropertyNames`, and an
  `isSealed` / `isFrozen` that would have to walk, abort on any of the realm's own objects
  (`abortWhereRealmObject`: the root and every held prototype, by identity in the realm). `keys` and the mutators
  still answer them: enumerable properties of a built-in prototype are the program's own additions.
- **Identity-only constructors** (`Array`, `Boolean`, …): their unknown statics can only make a level fail, so
  `isSealed` / `isFrozen` answer `false` and abort only where the known properties would answer `true`.

**Where the state lives.** `nonExtensible` in the object's flags word (a function's bag); a level is the attributes
of each own property, set through the kernel's data define and read through `eachOwnKey`. No second object model, no
object-level sealed/frozen bit.

**The write check.** One test, `refuseNewKey` in `buildSourceObjectSetDefinition` (OrdinarySet's CreateDataProperty),
emitted only where the program calls `js.object.set-integrity`. Named write, compound assignment, `++` / `--`, a
constructor's `this.x =`, an array's `length` write and a write through a prototype chain all are `js.object.set`;
`delete` is the kernel's DeleteOwn and the defines are ValidateAndApplyPropertyDescriptor, which already read the
attributes. Not reachable on main at all, so not checked here: a computed-key write (`o[k] = v` refuses) and array
methods such as `push` (abort); both must go through `js.object.set` when they land.

**ES5 or node.** node's rule (ES2015+), as test262's current files encode it (`isFrozen/15.2.3.12-1-3.js`,
`isSealed/15.2.3.11-1.js`, `isExtensible/15.2.3.13-1-3.js`, `freeze/15.2.3.9-1-3.js`,
`preventExtensions/15.2.3.10-1-3.js`, `keys/15.2.3.14-1-1.js`).

**Proof** (local node 22; other agents on the machine):

- Probes vs node in a fresh realm, each agreement with a wrong twin: 94 programs: right 66, refused 3, aborted 25,
  wrong 0, invalid 0, exceptions 0. Three wrong values were found on the way and fixed: `keys` returned no enumerable
  key (a bitwise AND of a test and a flag), `getOwnPropertyNames` of an error lacked `stack`, and of
  `Error.prototype` had another order. Three of the aborts are main's (`o.a--` as a value, a `var Object` shadow, a
  mixed-kind ternary). About a third of the probes ran before the last two changes and were not all run again; the
  test file and the test262 directories were.
- test262, Prepared path, pass / fail / compile error, ES5-named files (`seal`: the first 30 files, it has no
  ES5-named ones). Base: 0 pass in every directory.

  | directory | files | base | head |
  | --- | ---: | --- | --- |
  | preventExtensions | 34 | 0 / 0 / 34 | 13 / 1 / 20 |
  | isExtensible | 36 | 0 / 0 / 36 | 27 / 2 / 7 |
  | isSealed | 30 | 0 / 0 / 30 | 21 / 3 / 6 |
  | freeze | 44 | 0 / 0 / 44 | 17 / 3 / 24 |
  | isFrozen | 56 | 0 / 0 / 56 | 42 / 5 / 9 |
  | keys | 49 | 0 / 2 / 47 | 23 / 0 / 26 |
  | getPrototypeOf | 37 | 0 / 2 / 35 | 11 / 18 / 8 |
  | seal (30) | 30 | 0 / 0 / 30 | 9 / 3 / 18 |
  | total | 316 | 0 | 163 |

  Every head "fail" is a run-time abort, none a thrown assertion. Four passing files with the last assertion flipped
  all fail. What the rest stop at: `Math` not in scope 58 (the harness), array literals 17, a computed-key read 9,
  `RegExp` / `Date` / `JSON` 25; aborts: `getPrototypeOf` of a function or a primitive 18, the global object 4,
  String objects and `arguments` 6, an error's `isSealed` 3.
- Bytes, Prepared path, base vs head, 9 programs: 8 identical (objects, defineProperty, arrays, `var O = Object`, a
  static as a value, errors, for-in, the `assert.js` + `sta.js` prelude). The ninth reads
  `Object.getOwnPropertyNames` as a value (propertyHelper's three lines): 161,459 → 163,073 B, its rung is the
  algorithm now. Ordinary pipeline, 4 programs × gc / standalone: identical.
- Tests: `tests/issue-7670-object-statics-es5.test.ts`, 22 rows (13 agreements with wrong twins, 8 aborts, 1 refusal);
  about 4.6 minutes under vitest on the shared machine (the push hook gives the six changed test files 20 minutes
  together, so wrapper and function receivers are probed, not pinned). Rows moved in five existing files because the
  static they used as "not native" is native now: #7580 (the abort row of `getOwnPropertyNames` through the value is gone, the
  unheld static is `assign`), #7574 and #7350 slice 1 (`values` instead of `keys`), #7354 M refusals (`assign`
  instead of `freeze`), #7354 M prototype premise (`Object.getPrototypeOf(1)` is the run-time abort, no longer the
  compile refusal). In the M-refusals file three rows were red on main since #7557 (a read of `o.hasOwnProperty` is a
  value now, no abort); the row list excludes the methods the realm holds.
- `src/ir/from-ast.ts` 17,044 → 17,044. New files 188 and 174 lines. Gates (LOC, function, coercion, oracle, dead
  exports, import cycles, IR layering; LOC and function also against `origin/main`), typecheck and the
  compiler-boundaries inventory pass.

**Refused or aborting, by design or left for a later slice**

- `getPrototypeOf` of a function (needs the Function family brought by the static, as `keys` brings Array) and of a
  primitive (its wrapper's prototype).
- Every static on the global object, on `Object.prototype`, `Function.prototype`, a non-empty String object;
  `keys` / `getOwnPropertyNames` of a string primitive; `getOwnPropertyNames` of a function (V8's own `arguments`).
- `getOwnPropertyNames`, and a walking `isSealed` / `isFrozen`, of a built-in prototype (above).
- A replaced static: the statement form and every alias route abort, a computed key refuses (#7580's `fixed`).
