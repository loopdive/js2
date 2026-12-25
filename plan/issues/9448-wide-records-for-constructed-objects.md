---
id: 9448
title: "Prepared path: wide records for objects whose constructors are chosen at run time"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7983, 8857, 9008, 9296]
---

# #9448: shapes for objects of any width

## Problem

TypeScript's compiler, itself compiled with js2, takes about nine times as long as in V8 (scan, parse and bind, measured
below). A third of that time goes into its syntax nodes. A node has ten to thirty properties, each of them an entry of
32 bytes in a hash table of its own, so making a node means filling a table, and reading a field means searching one.

Compact records (#7983) would avoid that, but not here:

- they hold nine properties at most;
- a program with receiver layouts holds them only where it calls constructors by name. TypeScript picks its constructors
  at run time (`new (nodeConstructor || (nodeConstructor = ...))(kind, pos, end)`).

## Implementation Plan

An object of a constructor starts as a **wide record**: a shape, which all objects share that got the same keys in the
same order, and one array of values that grows. Everything a shape cannot say (a deleted key, another attribute, a frozen
object, a 65th key) turns the record into the ordinary object, for good, as compact records do. So does a key that is not
yet a property key: `o[name]` with a text the program put together, or a symbol.

The first 32 prototypes that a constructor uses get a root shape. Objects of any other prototype, and those with more than
four prototypes above them, start as ordinary objects, because their appends would search the chain each time.

| Module (`src/backend/wasmgc/program/`) | Holds |
|---|---|
| `wide-record-layout.ts` | the types, the allocation, the append, the way back to a property table |
| `wide-record-shapes.ts` | search in a shape, the step to the next shape, the first shape of a prototype, and what a shape remembers about prototypes |
| `wide-record-access.ts` | Get, Set and define in front of the general operations |
| `wide-records.ts` | the pass. It runs where compact records leave the module as it is, so no program holds both |

What both kinds of record need moves out of the compact modules:

| Module | Holds, for both |
|---|---|
| `record-allocation.ts` | the constructor's allocation and the fields every object starts with |
| `record-table-reads.ts` | the guard of a live record, and what the code around it does: a table read turns a record into an ordinary object, a copy of two tables declines, a training probe leaves |
| `record-shadowing.ts` | the searches of the prototypes for an absent key |

An inherited read or a setter goes to the prototype with the record as the receiver, as the specification says it, so
neither costs the record its shape.

Acceptance: every row of `tests/issue-9448-wide-records.test.ts` agrees with node; all answers of TypeScript's scanner,
parser and binder stay the same as in node; programs with compact records and programs with fewer than 128 written names
keep their bytes. Code quality: one concern per module, and nothing that compact records already have is written twice.

## Result

Base and head at the same commit, main `7306562e4d`, 2026-12-25, Node 25.9, 4-core cloud box, nothing else running. Bench:
TypeScript 5.9.3's scanner, parser and binder over `lib.es5.d.ts` and `src/ir/from-ast.ts` (six inputs), median of the later
rounds, three runs in turns.

| | Time per round | Memory (RSS) |
|---|--:|--:|
| main | 1.65, 1.61, 1.60 s | 1.23 GB |
| this change | 1.29, 1.25, 1.26 s | 1.02 GB |
| V8 | 0.19 s | 0.28 GB |

- All six answers are the same as in node.
- With a prototype of this change, PR 9186 and #9360, the whole type checker compiles (22 min, 9.6 GB) and answers all seven
  programs of `scripts/typescript-compiler` like node. One round takes 2.1 to 2.2 s, in V8 0.39 to 0.44 s.
- The 777 programs of `scripts/prepared-byte-identity.mts` that compile keep their bytes. `pnpm run check:speed` reports
  "same code" for Acorn (both backends) and all six Octane programs.

Small loops, best of four rounds, main against this change (two runs each):

| | main | this change |
|---|--:|--:|
| 1M objects with three keys | 119, 121 ms | 106, 101 ms |
| 100k objects with ten keys, all kept | 57, 53 ms, 63 MB | 21, 20 ms, 26 MB |
| `delete` on each of 500k objects | 64 ms | 79, 83 ms |
| `for-in` over each of 300k objects | 56, 57 ms | 69, 76 ms |
| objects of a prototype without a root (300k, five prototypes above) | 118, 110 ms | 134, 142 ms |

The last three are the price: an object that loses its shape at once is stored twice, and a constructor without a root asks
for it. In the bench above no record became an ordinary object (CPU profile).

## What is left

- Object literals still get a property table; only the objects of constructors are records.
- `node.kind === X` tries the property table first (`__read_literal_field`) and then calls the general read.
- A key put together at run time could be turned into a property key first, so the record keeps its shape.
