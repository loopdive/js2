---
id: 10890
title: "Objects of classes and literals are found as keys of Map and Set in constant time"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: runtime
goal: performance
sprint: current
related: [8482, 8948, 9486, 10767]
assignee: "loopdive/claude-struct-keys"
layer-budget-allow-middle:
  count: 41
  reason: "2027-01-01: the flow has to collect the keys of collections, and the header a place for their number. The makers of structs, which each built the header themselves, now share newStruct and newArrayStruct; that takes out fewer lines than the two add."
layer-budget-allow-built-ins:
  count: 10
  reason: "2027-01-01: the key's hash gets a second kind of object. Both kinds share the instructions that read or give a number."
layer-budget-allow-output:
  count: 2
  reason: "2027-01-01: one parameter that hands the header's type from the program to the collections."
---

# Objects of classes and literals are found as keys of Map and Set in constant time

## Problem

`map.get(key)` took longer the more keys the map had, where the keys came from a constructor, a class or an object literal.
ns per `get` on main de2e914a95 (2027-01-01, 4 cores, Node 25.9; two sizes of the map):

| keys | native, 50 | native, 1,000 | WasmGC, 50 | WasmGC, 1,000 | Node, 50 | Node, 1,000 |
| --- | --- | --- | --- | --- | --- | --- |
| constructor | 140 | 2,388 | 289 | 5,297 | 5 to 8 | 7 to 10 |
| class | 141 | 2,372 | 286 | 5,242 | 5 to 8 | 7 to 10 |
| literal | 140 | 2,371 | 286 | 5,266 | 5 to 8 | 7 to 10 |
| other objects | 13 to 14 | 13 to 14 | 12 to 23 | 12 to 23 | 5 to 8 | 7 to 10 |

`__realm_key_hash` (#8482) gives an object a number the first time it is hashed and keeps it in the object. It knows ordinary objects,
functions and proxies. The structs of #8948 are none of these, so they all had the hash 0 and stood in one chain.

## Implementation Plan

- A class `IDENTIFIED_HEADER` (`sealed-header.ts`) stands between the header of the structs and those of the instances. It has a second
  field, `[[Identity]]`, which is null until the object is hashed. The header itself is the same in every program (#10837) and stays so. The key's
  hash (`key-hash-body.ts`) reads it or puts the next number there, with the instructions that it already has for ordinary objects.
- Only programs in which a struct can be a key get that class and the arm: the object flow collects what `set`, `add` and the
  constructors of Map, Set, WeakMap and WeakSet put in (`collectionKeys`), and `SealedFacts.areKeys` asks whether a struct is among it. A key
  that the flow misses is found as slowly as before and never wrongly.
- Five places put the header's fields together by themselves. They now share `newStruct` and `newArrayStruct` (`sealed-values.ts`), and the
  built-ins that fill collections share `insertEntry` and `insertKey`.

Acceptance: a lookup takes the same time with 50 and with 1,000 keys on both backends; programs without such keys keep their bytes;
making an object takes as long as before. Code quality: one place that builds a struct's header, one that gives out identities.

## Result

Same program and machine, ns per `get`:

| keys | native, 50 | native, 1,000 | WasmGC, 50 | WasmGC, 1,000 |
| --- | --- | --- | --- | --- |
| constructor | 14 | 14 | 32 | 13 |
| class | 14 | 14 | 21 | 19 |
| literal | 14 | 14 | 22 | 22 |

The first figure of each run on WasmGC includes the time in which V8 compiles the code.

- Making objects: 5,000,000 in 31 ms native (before 31 to 32) and 39 ms on WasmGC (37 to 38), in a program that has such keys.
- Each object of such a program is one reference larger.

Left open: a program that is linked with a library compiled before (`--library-link static`, or `--native -O0 --cache-dir`, and only if
it needs one, for instance to print an object) is as slow as before. The library's hash function is compiled before the program's structs are known. Its structs still have the field. Arrays as keys were never structs, so they were fast before.

### Could the rule be more general?

The general rule would be that every struct has `[[Identity]]`, with no question to the object flow. Measured on 2027-01-01 on this branch
(`areKeys: true`) with `check:speed` against its merge base, three runs on WasmGC:

| program | time with the field in every struct |
| --- | --- |
| splay | 1.07 to 1.10 times as long |
| raytrace | 1.01 to 1.03 times as long |
| acorn (both backends), crypto, richards, deltablue, navier-stokes | no measurable loss (one run) |

Programs that make many small objects would pay for lookups that they never do, so the question stays. It is one fact for all kinds of
structs and all keyed collections, not one per case.
