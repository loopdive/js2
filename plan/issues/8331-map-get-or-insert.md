---
id: 8331
title: "Map and WeakMap getOrInsert / getOrInsertComputed on the Prepared path"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: medium
horizon: s
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7933, 8126]
assignee: "ttraenkler/sendev-builtins"
---

# Map and WeakMap getOrInsert / getOrInsertComputed

ES2026 upsert (§24.1.3.7, §24.1.3.8, §24.3.3.5, §24.3.3.6). The catalog already lists both members on
`Map.prototype` and `WeakMap.prototype` (`KEYED` in `src/shared/contracts/keyed-collections.ts`) but neither has an
algorithm, so each is an `unavailable` function object whose call traps.

## Implementation Plan

### Measurement

Standalone, `TEST262_COMPILER_PATH=ir`, CI settings, run on 2026-12-21 at main `f7a235c5be`, the 72 files of
`test/built-ins/{Map,WeakMap}/prototype/{getOrInsert,getOrInsertComputed}`: 12 pass, 59 fail, 1 compile error.

| First failure | Files |
| --- | --- |
| `unreachable`: the call of the `unavailable` method | 57 |
| unknown thrown value: a symbol key on `WeakMap.prototype.set` in the test's setup | 2 |
| compile error `closure params must have annotations` (`check-callback-fn-args.js` of Map) | 1 |

The 12 that pass read only `length`, `name`, the property descriptor or `new` on the function object.

Eight of the WeakMap files use a symbol as the key (`adds-symbol-element`, `returns-value-if-key-is-*-symbol-key`,
`throw-if-key-cannot-be-held-weakly`, which also needs a registered symbol refused). The existing weak-key guard of
`put` admits objects only, so these need CanBeHeldWeakly (§9.14) as the spec has it.

### Target structure

- `src/shared/contracts/keyed-collections.ts`: `getOrInsert` and `getOrInsertComputed` join `CollectionMethod` and the
  `native` lists of Map and WeakMap. The catalog rows, the rung names and the dispatch chain all derive from `native`,
  so nothing else is registered by hand.
- `src/ir/program/dynamic-collections.ts`: one algorithm factory `upsert(computed)` next to `get` and `put`, entered
  twice in `ALGORITHMS`. It serves Map and WeakMap through the `collection` it is given, as `put` does.
- Reuse, no new storage primitive: `lookup` (canonical key, `collection-find`), `collection-entry`,
  `collection-put`, `callbackCall`, `operand`, `typeErrorAnswer`.
- Duplicates removed in the same change:
  - the entry read that `get` and `forEach` hold inline becomes `entryPart`, shared with `upsert`;
  - the weak-key guard that `put` holds inline becomes `requireKey`, shared with `upsert`, over one
    `canBeHeldWeakly` predicate (an object, or a symbol `js.object.symbol-key-for` answers no key for). `put` therefore
    admits unregistered symbols too, for `WeakMap.prototype.set` and `WeakSet.prototype.add`.

### Correctness criteria

- `getOrInsert(key, value)`: the present entry's value, else the entry is appended and `value` returned.
- `getOrInsertComputed(key, callback)`: IsCallable(callback) is checked first (a TypeError even when the key is
  present), then on WeakMap CanBeHeldWeakly(key). A present key answers without calling. Else the callback is called
  with `this` undefined and the canonical key; afterwards the key is looked up **again**, so an entry the callback
  added is overwritten in place and one it removed is appended; a throw leaves the map as the callback left it.
- Both look the key up after CanonicalizeKeyedCollectionKey, so `-0` finds and stores `+0`, and the callback receives
  `+0`.
- RequireInternalSlot on the receiver, per collection (a Map method on a WeakMap is a TypeError, and the reverse).

### Quality criteria

- One parameterised arm for the two methods and the two collections: no `collection.name` test, no copy of `get` or
  `put`.
- `dynamic-collections.ts` grows by the algorithm only; `put` and `get` get shorter by what moves into the shared
  helpers.
- JS-environment output byte-identical: nothing outside the Prepared realm path is touched.
- Standalone size, measured by the review (2026-12-21, head `af02a472fc`): a Map or Set program that never names the
  new methods grows by 8 to 16 bytes; a program without a collection is
  byte-identical.

### Tests

`tests/issue-8331-map-get-or-insert.test.ts`, compiled on the Prepared path.

## Result

Same run settings, 2026-12-21, the 72 files:

| Tree | Pass |
| --- | --- |
| main `f7a235c5be` | 12 |
| this branch merged with main `ff5b260c18` | 67 |

No file went from pass to another verdict. Per directory after the change: Map `getOrInsert` 14 / 14, Map
`getOrInsertComputed` 16 / 19, WeakMap `getOrInsert` 17 / 17, WeakMap `getOrInsertComputed` 20 / 22.

The five that still fail stop outside the collection algorithm:

| Files | What stops them |
| --- | --- |
| `does-not-evaluate-callbackfn-if-key-present.js` (Map, WeakMap), `callbackfn-throws.js` (WeakMap) | `assert.throws(Error, fn, Error)` passes a built-in function as the message; `+` of a function needs its source text, which the closure does not carry (run-time abort in `__to_primitive_function_default`) |
| `this-not-object-throw.js` (Map `getOrInsertComputed`) | a BigInt literal in a closure: `ir/from-ast` has no `BigIntLiteral` |
| `check-callback-fn-args.js` (Map `getOrInsertComputed`) | a rest parameter on a function expression: `closure params must have annotations` |

### What changed

- `keyed-collections.ts`: the two names in `CollectionMethod` and in the `native` lists of Map and WeakMap.
- `dynamic-collections.ts`: `upsert(computed)`, entered twice in `ALGORITHMS`; `entryPart` (the entry read of `get`,
  `forEach` and `upsert`), `requireKey` over `canBeHeldWeakly` (the weak-key guard of `put` and `upsert`) and
  `requireCallback` (the IsCallable step of `forEach` and `upsert`).
- `WeakMap.prototype.set`, `WeakSet.prototype.add` and the weak constructors now take an unregistered symbol and
  refuse a registered one, as CanBeHeldWeakly says; before, every symbol was refused.
- `tests/issue-3518-native-realm-requirements.test.ts`: the four new rows. The pinned list was already behind main by
  four rows of other issues (`%Array.prototype.toLocaleString%`, `%Symbol.for%`, `%Symbol.keyFor%`,
  `%get TypedArray.prototype.Symbol.toStringTag%`), so the test failed before this change. The first three are added
  in the lines open PR 8340 adds them, so the two edits merge as one.
