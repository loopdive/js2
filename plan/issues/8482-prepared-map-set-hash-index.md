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
3. **Removal** keeps the slot; its entry has the tombstone key, which equals nothing, so a probe goes on past it. A new
   entry with the same hash takes that slot, so a key removed and set again in turn stays at one. `clear` drops the index. Growing makes a new index from the live entries only.
4. **`first`**: the collection keeps how many of its leading entries are removed, and `collection-next` starts there.
   That makes the LRU case constant per step. The vectors still only grow; giving memory back is #8506.
5. **The hash of a key** (new module beside the storage), equal for keys that are SameValue; `sameValue` is asked only
   where the hashes are equal:
   - Number: its 64 bits mixed, every NaN one constant. The caller already turns -0 into +0.
   - String: a hash of its own, bounded in steps (see "String keys" below; first it was the content hash of property
     keys, which made look-ups by a slice slower than the scan).
   - Symbol: its id. BigInt: the low 64 bits its carrier holds; one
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
index's layout, one hash function, no branch per collection; the bodies use the helpers of `emit-idioms.ts`.

### String keys (revised 2026-12-23 after the review)

The hash of a property key is cached in a literal and in a flattened rope only; a slice (`slice`, `split`) has no slot
for it, so every look-up read the whole key. And hashing a rope flattens it: a text that grows by a piece at a time and
is looked up at each step was copied whole each time, a quadratic program that was linear before. So
(`string-sample-hash.ts`):

1. Up to 64 code units all are read. Of a longer string the 32 at either end are, then ever fewer inwards: 118 of 200,
   260 of 2,000, 306 of 4,096.
2. Over 4,096 code units only the length counts, so no long rope is flattened. The scan too compared lengths first.
3. Keys that differ only where none is read share a hash and are compared, which is what the scan did. To stop that from
   growing with the collection, a collection that meets more than 16 live entries with the hash of a new key hashes its strings
   of up to 4,096 code units whole from then on.
4. A look-up hands the hash of a key it did not find on to the insertion, as its negative answer.

Every look-up thus costs a bounded number of steps more than the scan at most.

## Limits

Different keys of one same length over 4,096 code units are compared one by one, as before this issue: 300 keys of 5,005
code units take 434 ms (421 before; the first version of this change took 6).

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

**String keys** (2026-12-23, user CPU ms, minimum of five alternating runs in one process, a loaded machine): the base
bf5a6e1fe2, the first version 208e7e2390, and this one.

| Program | Base | First version | Now |
| --- | --- | --- | --- |
| 12 slices of 20,000, 12,000 look-ups | 1.4 | 264.2 | 1.4 |
| 100 slices of 2,000, 40,000 look-ups | 65.1 | 143.9 | 64.7 |
| 12 slices of 200, 120,000 look-ups | 12.9 | 31.4 | 17.3 |
| 12 slices of 20, 120,000 look-ups | 12.6 | 7.4 | 7.2 |
| 20 short keys, 3,000 misses with fresh slices of 5,000 | 0.7 | 15.9 | 0.2 |
| 9 short keys, a growing text looked up 30,000 times | 3.2 | 1,042.3 | 1.7 |
| 1,500 keys of 300, a number in the middle | 366.6 | 2.7 | 1.8 |
| 1,000 states of a grid of 400 | 122.1 | 23.6 | 19.1 |
| 2,000 keys with a common prefix of 60 | 157.7 | 1.1 | 0.9 |
| 12 literals, 400,000 look-ups | 44.5 | 23.5 | 26.8 |
| 12 numbers, 600,000 look-ups | 31.3 | 21.9 | 21.6 |
| 3,000 objects | 85.4 | 1.5 | 1.3 |

Small Maps: 20,000 of 8 entries 8.5 before and 8.3 now, of 9 10.1 and 11.4, of 20 33.4 and 20.5; 100,000 of 3 entries
16.2 and 18.0. The first table has 64 slots now, not 32. The first table
of this section was measured on the first version and not repeated.

**After the merge with main** (2026-12-23, user CPU ms, minimum of five alternating runs in one process, a loaded machine;
main 14e99a97b8 with PR 8791 against this change, which now reuses the slot of a removed key):

| Program | Main | Now |
| --- | --- | --- |
| one number of 1,000 removed and set again, 20,000 rounds | 857.0 | 1.6 |
| one string of 1,000 removed and added again, 20,000 rounds | 724.0 | 1.6 |
| 16,000 numbers, insert and look up | 939.4 | 1.2 |
| LRU cache of 1,000, 16,000 steps | 312.1 | 3.7 |
| 40 keys of 4,000 that differ where the sample does not read, 40,000 look-ups | 637.9 | 77.0 |
| the same keys as slices, 4,000 look-ups with a fresh slice each | 72.1 | 15.7 |
| 100,000 Maps of three entries | 9.5 | 9.1 |
| 20,000 Maps of nine entries | 7.3 | 6.9 |

Before the reuse, each round left one more slot with the hash of that key, and every later look-up of it went over all of
them until the table was made anew.

The two rows of 4,000 characters are the cost of hashing keys whole: about 2 to 4 µs for a look-up.

These programs grow by 1,454 to 2,249 bytes, one with a `WeakRef` or a `FinalizationRegistry`, which use the same storage,
by 1,180 and 2,392. The 805 programs of `prepared-byte-identity.mts` are identical to main 460f3d642b.

**Tests against the scan.** A counter of key comparisons in the emitted module: 1,000 numbers and 1,000 strings, inserted
and looked up, take fewer than 2,500; without an index they take 4,000,000. The same counter pins the change to whole
strings, and a counter of hashing steps pins the bound for long ones. A Proxy is a key by its identity (no trap runs),
a BigInt by its value (narrow, wide, negative, literal or `BigInt("...")`), both checked against node.

**Bytes** (2026-12-23, against bf5a6e1fe2). The 805 programs of `prepared-byte-identity.mts` are identical. 37 programs with
a collection grow by 827 (an empty Map) to 1,692 bytes (an LRU cache); the first version
grew them by 551 to 1,350 (the reviewer measured 592 to 1,381 on other programs).

**test262** (2026-12-23): 201 files of the collections, Proxy, JSON and private class elements have the same verdicts as on
bf5a6e1fe2, 143 pass.

Functions, classes, generators, bound and built-in functions as keys are found again after a property was defined on
them; objects after 12 properties were added, after a freeze and after a delete.
