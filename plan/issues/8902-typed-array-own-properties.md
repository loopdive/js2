---
id: 8902
title: "IR: the elements of a typed array are its own properties"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: typed-arrays
es_edition: ES2015
goal: ir-only
related: [7354, 7978, 8158, 8559, 8653, 8890]
assignee: "ttraenkler/legacy-migration"
origin: "Project lead, 2026-12-24: move what the old direct code generator can do and the IR cannot onto the IR"
---

# #8902 — A typed array's elements as own properties

## Problem

```js
const t = new Uint8Array([1, 2]);
Object.keys(t);                                  // stopped at run time
Object.getOwnPropertyDescriptor(t, "0");         // stopped at run time
Reflect.defineProperty(t, "0", { value: 7 });    // stopped at run time
Object.freeze(t);                                // stopped at run time
```

The IR path (`TEST262_COMPILER_PATH=ir`) answers reads, writes, `in` and `delete` of an element since #7978. Every other
question about own properties stopped by name (`typed-array-internal-method-the-realm-does-not-model`), because the
ordinary answer would have left the elements out. 88 files of test262 that the old compiler passes stopped here or next to
it (CI report of the IR path, main 93444e9a1).

## Implementation Plan

**Measured (2026-12-24, main 93444e9a1):** none of the 88 files passes on the IR path. 60 are
`TypedArrayConstructors/internals/{DefineOwnProperty,GetOwnProperty,OwnPropertyKeys,Set}`, 25 are `Object/{seal,freeze}`,
of which 9 are about a proxy and 5 make a function from code text.

**Source.** The old compiler does this in `src/codegen/ta-dyn-mop.ts` (`[[DefineOwnProperty]]`, `[[GetOwnProperty]]`) and
`src/codegen/ta-dyn-own-keys.ts` (own keys). Taken from there: the order of the checks of a definition, and that `length`
is no own key. Not taken: its shape, one guarded arm in front of each of nine host-named functions. The realm's kernel has
one `ownDescriptor` and one `ownKeys` that all its walks use, and a String object already lists virtual indices there.

| What | Where |
|---|---|
| an element's descriptor and the number of elements | `realm-typed-array-access.ts`: `buildOwnElementDefinition`, `buildOwnElementCountDefinition` |
| the kernel asks them once each | `ownDescriptor` behind `withOwnElement`; `ownKeys` has the TypedArray as one more receiver of virtual indices. Every list, `for`-`in`, spread, `JSON.stringify` and integrity test follows |
| definition of an element (§10.4.5.3) | the IR, `dynamic-typed-array-define.ts`, one shared function per program: converting the value may call the program, which the kernel does not |
| which sites take it | `whereTypedArrayElement` in `typed-array-element-keys.ts`: `Object.defineProperty`, `Reflect.defineProperty`, a proxy's forward, `Reflect.set` with another Receiver, and the element write, which had the test written out |
| `Object.seal`, `Object.freeze` | `buildElementIntegrityDefinition`: no more extensions, then the TypeError where there are elements |
| the same two of a proxy | `proxy-integrity.ts`: a loop over the proxy's keys (`forEachKey`, `proxyKeyList`) with its descriptor and definition traps, all of which existed |

Next to it, because the same files need it: `Reflect.defineProperty` answers `false` for a new property of an object that
is not extensible (it stopped), and `ordinaryDefine` owns the case of an array's `length`, which `Reflect.defineProperty`
handed in as a callback.

**Acceptance:** the gap files about typed arrays pass; no file that passed stops passing; a program that uses none
of this (no typed array, no `Reflect.defineProperty`, no seal or freeze of a proxy) keeps its bytes; what is still not modelled stops by name.

**Code quality:** one test of the key for all sites, no arm per kernel entry, no second walk over own keys, the
new modules of the element steps and the proxy under 100 lines each.

## Result

Measured on 2026-12-24 with the IR path's test262 runner (standalone, `JS2WASM_EVAL_ENGINE=interpreter`), per file:

| | Before (main 93444e9a1) | After |
|---|---|---|
| gap list, 88 files | 0 pass | 80 pass |
| guard list, 120 files that pass on main | 106 pass, 14 timed out | 120 pass |

The machine was overloaded. The run before timed out on 69 of the 208 files (55 of the gap list, all of which fail in the
CI report), so the runs after had 150 s per file instead of 30 s, and the 20 files that did not pass the first of them
(three had timed out) ran again after the change to proxies. The guard list was not run again after that change.

**After the review**, on main d85e64513b: the gap list again (80 pass, the same 8 left) and every third file of the guard
list (40 of 40).

**Bytes.** All 805 programs of `scripts/prepared-byte-identity.mts` are the same as on main d85e64513b. A program that holds
a typed array grows by about 0.8 % (92,475 to 93,244 bytes, not optimised), and one that also defines through a proxy by
2.5 % (202,209 to 207,214).

**Left, 8 files:**

| Files | Why |
|---|---|
| 5 `Object/seal/seal-{arrow,async,asyncarrow,asyncgenerator,generator}function` | `new Function()` of code text: another work item |
| `TypedArray/prototype/buffer/this-inherits-typedarray`, `with/set-mutable-binding-…-typed-array-in-proto-chain-strict-mode` | a typed array as another object's prototype still stops by name: the ordinary walk up the chain would need the element steps at each link |
| `TypedArrayConstructors/ctors/no-species` | reads `__proto__` of an object, which needs the accessor of `Object.prototype` |

`Object.defineProperties` on a typed array, `Object.isFrozen` and `Object.isSealed` of a proxy, a key of more than 15 digits,
and `Object.seal` and `Object.freeze` of a view on a resizable buffer also still stop by name.

**Where Node 22 differs.** It lets `Object.seal` of a typed array with elements succeed and calls it sealed. An element's
`configurable` cannot be `false`, so the specification has a TypeError, which test262 and this path follow. It also calls a
frozen typed array on a detached buffer not frozen. The test asserts the specification's answers for these.

## Tests

`tests/issue-8902-typed-array-own-properties.test.ts`: 12 programs that agree with Node, one with the specification's
answers, 2 stops by name. Six older tests pinned stops that are answers now (#7978, #8166, #8370, #8507, #8586, #8651):
four compare with Node instead, two dropped the case, which the new test has; the one in #8158 names
a proxy operation that still stops.

## Review (2026-12-24)

| Finding | Outcome |
|---|---|
| A `JSON.parse` reviver that meets a typed array stored its elements as entries beside them, and read them as `undefined` | Fixed: the realm's data define writes an element itself (`buildElementDefineDefinition`), and the reviver reads one as its own property |
| `map` and `filter` of an array whose species answers a typed array did the same | Fixed by the same define: an index past the end is the TypeError, a value that needs a conversion (`map` answering a string) stops by name, as the realm cannot call the program |
| `Reflect.defineProperty` asked the object whether it takes the property before it ran the getters of the attributes | Fixed: `toPropertyDescriptor` first, `ordinaryDefine` takes its answer |
| The element count of a live view and "has this descriptor a field" were written out more than once | One `liveElementCount`, one `hasField` |
| `dynamic-object-statics.ts` and `proxy-integrity.ts` import each other | The definitions are `dynamic-define-property.ts`, the dispatch on a proxy is `proxy-dispatch.ts`; the first file is 250 lines shorter |
