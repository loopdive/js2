---
id: 8482
title: "Prepared IR path: a hash index for Map and Set"
status: done
completed: 2026-12-23
created: 2026-12-22
updated: 2026-12-23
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
related: [7933, 8126, 8407, 8331, 8458, 8481, 8506]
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

## Implementation Plan (agreed 2026-12-22)

1. **Storage** (`runtime/wasmgc/values/realm-collection-bodies.ts`): the two vectors stay, so an entry's index, the
   insertion order and an iteration under change stay as they are. Beside them the collection gets an index: an i32
   array with a power of two of slots, open addressing, a slot holding the key's hash and its entry's index. The five
   contracts and the IR above them do not change.
2. **Small collections have no index.** Up to eight entries the scan stays, and no key is hashed.
3. **Removal** keeps the slot; its entry has the tombstone key, which equals nothing, so a probe goes on past it.
   `clear` drops the index. Growing makes a new index from the live entries only.
4. **`first`**: the collection keeps how many of its leading entries are removed, and `collection-next` starts there.
   That makes the LRU case constant per step. The vectors still only grow; giving memory back is #8506.
5. **The hash of a key** (new module beside the storage), equal for keys that are SameValue; `sameValue` is asked only
   where the hashes are equal:
   - Number: its 64 bits mixed, every NaN one constant. The caller already turns -0 into +0.
   - String: the content hash of property keys (`__obj_hash`), which flattens a rope and is cached in the string.
   - Symbol: its id, by the same function. BigInt: the low 64 bits its carrier holds; one
     value has one carrier form (narrow or wide), so equal values agree. `undefined`, `null`, `true`, `false`: constants.
   - Object: a number the object gets the first time it is hashed, from a counter.
6. **Where an object keeps that number.** The runtime has nothing to use: WasmGC gives no address, and `$Object`'s
   fields all change with the object's properties, or are a bit word (`flags`) without room for a number. The proposal is one i32 field on `$Object`, only
   in programs that create a collection, by the mechanism of #8385 (`openObjectTypes`). A function keeps it on the
   object with its properties and a Proxy on its own elements object, by the lookup `private-element-bodies.ts` has,
   which moves to a module both use.

   The field is an `eqref` that holds an i31, not an i32 (agreed 2026-12-22): every optional field of an object starts
   null, and one rule makes the initial values of all layouts. The number has 31 bits; two objects that share one cost a
   comparison and no correctness. The index's table keeps 32 bits of hash for every key.
7. **One description of the layout.** `openObjectTypes` lists the optional fields (`OPTIONAL_OBJECT_FIELD`: private
   elements, identity) once; their positions are looked up by name in the reserved struct, and their number gives the
   initial values. All four combinations are tested.
8. **Compact records** (`compact-records.ts`) turned themselves off for an object with more fields. They take the
   optional ones over instead, so a program with a `Map` keeps them. Measured with record code beside a `Map`.
9. **The index is made anew** where more than half of its slots would be taken, removed entries included, with four
   slots for each live entry. Adding and removing in turn therefore keeps probes short.

Rejected for 6: a list on the key of the collections it is in (no hash at all, but an object in 16,000 sets, a hub in a
graph, is a scan again, and the key would keep the collections alive); a hidden property (seen by everything that
walks own keys).

Cost of the field, measured with the field of #8385 on object literals: 1,000,000 short-lived objects 24 ms against 22,
no difference at 100,000. Programs without a collection keep their bytes.

WeakMap and WeakSet use the same storage, so they get the index too. #8481 is then only about lifetimes.

Conflicts to expect: PR 8442 (Set methods, #8407) and PR 8399 (`getOrInsert`, #8331) use the same `collection-find` and
do not change the storage; they meet this issue in `native-realm.ts` alone. Whoever lands second runs their tests.

To measure besides the sizes above: 1, 4, 8 and 9 entries (build and look up), 100,000 Maps of three entries, numbers in
order, multiples of 1,024, fractions, strings with a long common prefix, adding and removing in turn at 1,000 entries,
an LRU cache, and the ten programs whose bytes grow most.

Acceptance: 64,000 inserts and lookups grow linearly; NaN, -0, ropes against flat strings, symbols, BigInt of both
widths and the receiver kinds of #8385 as keys agree with Node, as do deletes and adds during `for-of`, `forEach` and an
open iterator; programs without a collection keep their bytes and no guard file is lost. Code quality: one owner of the
index's layout, one hash function, no string hash beside the property keys', no branch per collection.

## Limits

A Proxy cannot be a key on this path yet: passing one to a built-in is refused by name ("call of a Proxy"), before this
issue too. The lookup serves it all the same, by the object that holds its private elements.

A BigInt key is hashed (plan, step 5), but no test pins it: this path takes a BigInt whose type the checker cannot see
only with PR 8469.

## Result (2026-12-22, base d169ffaeed, standalone, `prepared-program-required`)

CPU ms without the compile, best of two, a loaded machine; "before" is the same source without this change.

| Program | Before | After |
| --- | --- | --- |
| 16,000 keys, insert and look up: numbers in order | 3,105 | 11.2 |
| multiples of 1,024 | 3,095 | 9.8 |
| fractions | 3,793 | 9.8 |
| strings with a long common prefix | 9,059 | 14.5 |
| objects | 2,505 | 8.9 |
| a Set of 1,000 / 16,000 / 64,000 objects | not measured | 0.8 / 9.8 / 44.3 |
| adding and removing in turn, 1,000 live, the same keys | 982 | 3.2 |
| the same, new keys | 999 | 2.5 |
| LRU cache | 673 | 8.6 |
| building Maps of 1 / 4 / 8 / 9 entries | 0.7 / 3.5 / 11.3 / 16.0 | 1.0 / 3.4 / 10.7 / 16.2 |
| look-ups in them | 3.7 / 10.3 / 18.8 / 24.0 | 4.1 / 10.1 / 19.8 / 5.6 |
| 100,000 Maps of three entries | 25.2 | 25.1 |

Records beside a Map (best of two runs of five): 1,000,000 short-lived ones 60.7 and 63.6 before, 61.1 and 64.1 after;
5,000,000 reads 52.7 and 54.3 before, 51.7 and 54.3 after; 400,000 kept ones 164 and 141 before, 137 and 145 after.

**Bytes.** A program without a collection keeps its bytes (805 rows identical). 21 programs with one grow by 1,291 to
1,355 bytes. The ten largest:

| Program | Before | After |
| --- | --- | --- |
| iterator held open | 111,614 | 112,966 |
| LRU | 99,807 | 101,162 |
| WeakMap and WeakSet | 95,448 | 96,758 |
| clear | 91,675 | 92,976 |
| object keys | 88,296 | 89,607 |
| random operations against a model | 87,284 | 88,596 |
| remove and add again | 86,303 | 87,641 |
| remove while iterating | 85,883 | 87,221 |
| clear while iterating | 83,290 | 84,592 |
| LRU of 1,000 | 82,161 | 83,511 |

Functions, classes, generators, bound and built-in functions as keys are found again after a property was defined on
them; objects after 12 properties were added, after a freeze and after a delete.
