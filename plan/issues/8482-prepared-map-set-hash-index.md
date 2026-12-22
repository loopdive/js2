---
id: 8482
title: "Prepared IR path: a hash index for Map and Set"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: keyed-collections
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8385, 8480]
related: [7933, 8126, 8458, 8481]
---

# #8482 — a hash index for Map and Set

## Problem (measured)

`js.object.collection-find` scans the keys vector (#7933 left the index as a follow-up). CPU ms without the compile,
best of two, main b8631823f1, 2026-12-22, a heavily loaded machine. Map and Set have string keys, the weak ones objects:

| n | Making the keys | Map: insert (insert and look up) | Set | WeakMap | WeakSet |
| --- | --- | --- | --- | --- | --- |
| 1,000 | 0.4 to 0.8 | 8.3 (20.6) | 8.4 (21.8) | 6.4 (17.6) | 6.1 (18.6) |
| 16,000 | 4.7 to 5.9 | 1,734 (3,414) | 1,703 (3,442) | 1,357 (2,737) | 1,361 (2,718) |
| 64,000 | 62.5 | 45,774 (not measured) | not measured | not measured | not measured |

`collection-next` is a scan too: it passes every removed entry. `m.delete(m.keys().next().value)` with a `set`, the
usual LRU cache, visits all entries ever removed for each step.

## Implementation Plan (proposed, not agreed yet)

1. **Storage** (`runtime/wasmgc/values/realm-collection-bodies.ts`): the two vectors stay, so an entry's index, the
   insertion order and an iteration under change stay as they are. Beside them the collection gets an index: an i32
   array with a power of two of slots, open addressing, a slot holding the key's hash and its entry's index. The five
   contracts and the IR above them do not change.
2. **Small collections have no index.** Up to eight entries the scan stays, and no key is hashed.
3. **Removal** keeps the slot; its entry has the tombstone key, which equals nothing, so a probe goes on past it.
   `clear` drops the index. Growing makes a new index from the live entries only.
4. **`first`**: the collection keeps how many of its leading entries are removed, and `collection-next` starts there.
   That makes the LRU case constant per step. The vectors still only grow; giving memory back is not part of this.
5. **The hash of a key** (new module beside the storage), equal for keys that are SameValue; `sameValue` is asked only
   where the hashes are equal:
   - Number: its 64 bits mixed, every NaN one constant. The caller already turns -0 into +0.
   - String: the content hash of property keys (`__obj_hash`), which flattens a rope and is cached in the string.
   - Symbol: its id, by the same function. BigInt: its low 64 bits, if narrow and wide forms of one value agree there
     (to check first). `undefined`, `null`, `true`, `false`: constants.
   - Object: a number the object gets the first time it is hashed, from a counter.
6. **Where an object keeps that number.** The runtime has nothing to use: WasmGC gives no address, and `$Object`'s
   fields all change or are shared (`flags` has too few free bits). The proposal is one i32 field on `$Object`, only
   in programs that create a collection, by the mechanism of #8385 (`openObjectTypes`). A function keeps it on the
   object with its properties and a Proxy on its own elements object, by the lookup `private-element-bodies.ts` has,
   which moves to a module both use.

Rejected for 6: a list on the key of the collections it is in (no hash at all, but an object in 16,000 sets, a hub in a
graph, is a scan again, and the key would keep the collections alive); a hidden property (seen by everything that
walks own keys).

Cost of the field, measured with the field of #8385 on object literals: 1,000,000 short-lived objects 24 ms against 22,
no difference at 100,000. Programs without a collection keep their bytes.

WeakMap and WeakSet use the same storage, so they get the index too. #8481 is then only about lifetimes.

Acceptance: 64,000 inserts and lookups grow linearly; NaN, -0, ropes against flat strings, symbols, BigInt of both
widths and the receiver kinds of #8385 as keys agree with Node, as do deletes and adds during `for-of`, `forEach` and an
open iterator; programs without a collection keep their bytes and no guard file is lost. Code quality: one owner of the
index's layout, one hash function, no string hash beside the property keys', no branch per collection.
