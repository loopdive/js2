---
id: 9247
title: "Prepared path: a TypedArray as another object's prototype"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: runtime
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7978, 8902, 9036, 9189]
---

# #9247 — A TypedArray as a prototype

## Problem

`Object.create(typedArray)`, `Object.setPrototypeOf(o, typedArray)` and `new F` with such an `F.prototype` stopped at
run time. The realm refused the link, because its walk up the prototypes reads property tables and a TypedArray's
elements are in none: `o[0]` would have answered `undefined`, or a property of `Uint8Array.prototype`.

## Implementation Plan

For an element key the walk ends at the TypedArray, whether or not it has the element (§10.4.5.2, §10.4.5.4,
§10.4.5.5).

- `runtime/wasmgc/values/realm-typed-array-chain.ts` (new): the TypedArray at which the walk for a key ends (`holder`),
  and what `js.object.get`, `js.object.has` and `js.object.set` answer there. A write to a missing index is done
  without effect; one to an element's index goes on as below an object without the property.
- `realm-typed-array-access.ts` puts that arm behind the TypedArray's own arm. The index forms (`get-index` and the
  others) ask the key forms, so they need none.
- The walk goes over ordinary objects and functions. A proxy answers by itself.
- A global that the first link to a TypedArray sets keeps the walk from every other program. The three contracts that
  link (`create-with-prototype`, `set-prototype-link`, `link-constructor-heritage`) set it, and the creation of a
  generator, which takes its function's `prototype`. The walk exists only where a program holds TypedArrays and links.
- Writes with another receiver (`Reflect.set`, a proxy) are `dynamic-ordinary-set.ts`'s, which knew the rule already.

Code quality: one walk for the three entries; the refusal and its table entry go; no change in the IR.

## Result

- Six test262 files newly pass: `TypedArray/prototype/buffer/this-inherits-typedarray.js`,
  `TypedArrayConstructors/internals/Set/key-is-{canonical-invalid-index-prototype-chain-set,valid-index-prototype-chain-set,out-of-bounds-receiver-is-proto}.js`
  and the two `with/set-mutable-binding-binding-deleted-with-typed-array-in-proto-chain*.js`. Of 175 related files none
  is lost.
- `f[0]` of a function below a TypedArray, and of a generator whose function has one as `prototype`, answered from
  `Uint8Array.prototype`; now they read the element.
- The 805 programs of `scripts/prepared-byte-identity.mts` are byte-identical. A program that holds TypedArrays and
  links prototypes grows by about 360 bytes, and a loop of 1.5 million reads, writes and `in` tests with a changing key
  runs as fast as before; once a program has linked an object to a TypedArray, that loop takes about a fifth longer.

Open: a TypedArray as the prototype of `Number.prototype` and its siblings or of a built-in function is refused as
before; a numeric key of more than 15 digits stops by name below a TypedArray too, as on one.
