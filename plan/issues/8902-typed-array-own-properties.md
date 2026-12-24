---
id: 8902
title: "IR: the elements of a typed array are its own properties"
status: in-progress
sprint: current
created: 2026-12-24
updated: 2026-12-24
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

**Acceptance:** the gap files about typed arrays pass; no file that passed stops passing; a program without typed arrays
keeps its bytes; what is still not modelled stops by name.

**Code quality:** one test of the key for all sites, no arm per kernel entry, no second walk over own keys, the three
new modules under 100 lines each.
