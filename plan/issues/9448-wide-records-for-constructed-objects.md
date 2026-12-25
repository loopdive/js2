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
object, a 65th key, a key that is no hashed text) turns the record into the ordinary object, for good, as compact
records do.

| Module (`src/backend/wasmgc/program/`) | Holds |
|---|---|
| `wide-record-layout.ts` | the types, the allocation, the append, the way back to a property table |
| `wide-record-shapes.ts` | search in a shape, the step to the next shape, the first shape of a prototype, and what a shape remembers about prototypes |
| `wide-record-access.ts` | Get, Set and define in front of the general operations |
| `wide-records.ts` | the pass. It runs where compact records leave the module as it is, so no program holds both |

Reused from compact records, no copies: `record-allocation.ts` (the constructor's allocation) and `record-table-reads.ts`
(a table read turns a record into an ordinary object) are cut out of `compact-records.ts` and `compact-record-storage.ts`;
the search of the prototypes (`absentOnParents`, `shadowsData`) and `guardLiveRecord` take the fields they need instead
of a compact layout.

An inherited read or a setter goes to the prototype with the record as the receiver, as the specification says it, so
neither costs the record its shape.

Acceptance: every row of `tests/issue-9448-wide-records.test.ts` agrees with node; all answers of TypeScript's scanner,
parser and binder stay the same as in node; programs with compact records and programs with fewer than 128 written names
keep their bytes. Code quality: one concern per module, and nothing that compact records already have is written twice.

## Result

Base: main `7306562e4d`, 2026-12-25, Node 25.9, 4-core cloud box. Bench: TypeScript 5.9.3's scanner, parser and binder over
`lib.es5.d.ts` and `src/ir/from-ast.ts` (six inputs), median of the later rounds, two runs each, nothing else running.

| | Time per round | Memory (RSS) |
|---|--:|--:|
| main before #9061 and #9256, with PR 9186 | 1.62 s, 1.50 s | 1.26 GB |
| this change | 1.25 s, 1.18 s | 1.12 GB |
| V8 | 0.19 s | 0.28 GB |

- All six answers are the same as in node. No record became an ordinary object during the bench (CPU profile).
- With a prototype of this change, PR 9186 and #9360, the whole type checker compiles (22 min, 9.6 GB) and answers all seven
  programs of `scripts/typescript-compiler` like node. One round takes 2.1 to 2.2 s, in V8 0.39 to 0.44 s.
- The 777 programs of `scripts/prepared-byte-identity.mts` that compile keep their bytes. `pnpm run check:speed` reports
  "same code" for Acorn (both backends) and all six Octane programs.

## What is left

- Object literals still get a property table; only the objects of constructors are records.
- `node.kind === X` tries the property table first (`__read_literal_field`) and then calls the general read.
