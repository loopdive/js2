---
id: 7670
title: "Prepared path: the remaining ES5 `Object` statics (extensibility, seal/freeze, `keys`, `getPrototypeOf`)"
status: in-progress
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
| realm holds | `native-realm-requirements.ts` | `own-keys` brings the Array family, `prototype-of` the Object family; the contracts that read every own key hold every member of a pinned prototype (`COMPUTED_KEY_CONTRACTS`) | `HELD_FAMILIES`, `pinnedMembers` |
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
