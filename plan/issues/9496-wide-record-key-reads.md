---
id: 9496
title: "Prepared path: a read of a literal key from a wide record looks in the slots of the last reads first"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7983, 9296, 9448]
---

# #9496: reads by slot instead of by hash

## Problem

A wide record (#9448) finds a key by its hash in the table of its shape, inside the general Get. A tree of 9,452 syntax
nodes, written like TypeScript's, is read in 1.2 ms with js2 and in 0.35 ms with V8 (2026-12-25, Node 25.9). Hand-written
Wasm that compares the key of a known slot takes 0.16 ms.

## Implementation Plan

A shape also holds its keys by slot. Every literal key gets a place, which remembers the two slots the key was found in last.
A read compares the key of that slot with its own and loads the value. Objects of different constructors share the
answer where they hold the key in the same slot, as TypeScript's nodes do with `pos`, `end` and `kind`.

| Module (`src/backend/wasmgc/program/`) | Change |
|---|---|
| `wide-record-key-reads.ts` (new) | the reader, and the pass that turns reads of literal keys into calls of it |
| `wide-record-layout.ts`, `wide-record-shapes.ts` | the keys of a shape by slot, the type of a place |
| `wide-records.ts` | adds the readers |

- The pass runs last: the passes before it find their reads by the call of the fused read, and profiled sites stay as they
  are.
- An object that is no record goes to a copy of the general read without the test for a record, so it is tested once.
  The copy makes ordinary objects of the prototypes whose tables it reads, as the general read does.
- A key the record lacks goes straight to the prototype: the general Get would search the shape a second time.
- `literalOperands` holds what three modules worked out by hand: the literal key of an operand.
- Reused: `readBody` and `hashedKey` of `wide-record-access.ts`, `literalPropertyKey`, `projectionRewriter`, `guardLiveRecord`.

Acceptance: every row of `tests/issue-9496-wide-record-key-reads.test.ts` agrees with node, programs without wide records
keep their bytes, and nothing gets measurably slower. Code quality: one reader for fused and plain reads, and the pass
stays in one module.

## Result

Base main `ed54e933e9`, 2026-12-25, 4-core cloud box, Node 25.9.

| | main | this change |
|---|--:|--:|
| tree of 9,452 nodes: read | 1.16 to 1.21 ms | 0.81 to 0.83 ms |
| the same tree: set parents and flags | 1.16 to 1.22 ms | 0.96 to 0.98 ms |
| 10 M reads of two fields of a record | 180 to 189 ms | 74 to 81 ms |
| 10 M reads from two kinds of records in turns | 127 to 133 ms | 103 to 107 ms |
| 10 M reads of a field of an object literal | 62 to 66 ms | 62 to 66 ms |
| 5 M calls of an inherited method of a record | 46 to 47 ms | 50 to 54 ms |
| 3 M times `push` and `pop` | 63 to 66 ms | 63 to 65 ms |
| TypeScript 5.9.3 scan, parse, bind: best round of each of five runs, median | 1258 ms | 1273 ms |
| its module | 7,068,845 bytes | 7,080,741 bytes |

- TypeScript gains nothing: its time is spread over calls, numbers and texts. The difference above is within the spread of
  the runs (1254 to 1307 ms on main, 1261 to 1284 ms here).
- An inherited method costs a little more, because its key is looked for in the remembered slots first.
- `pnpm run check:speed` on main `954f8c6c3a`: "same code" for Acorn (both backends) and five of six Octane programs. Crypto
  has wide records there: it takes the same time and its module grows by 0.5 %.
