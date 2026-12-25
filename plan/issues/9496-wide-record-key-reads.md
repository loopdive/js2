---
id: 9496
title: "Prepared path: a read of a literal key from a wide record looks in the slot of the last read first"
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

A shape also holds its keys by slot. Every literal key gets a place, which remembers the slot the key was found in last.
A read compares the key of that slot with its own and loads the value. Objects of different constructors share the
answer where they hold the key in the same slot, as TypeScript's nodes do with `pos`, `end` and `kind`.

| Module (`src/backend/wasmgc/program/`) | Change |
|---|---|
| `wide-record-key-reads.ts` (new) | the reader, and the pass that turns reads of literal keys into calls of it |
| `wide-record-layout.ts`, `wide-record-shapes.ts` | the keys of a shape by slot, the type of a place |
| `wide-records.ts` | adds the readers |

- The pass runs after the property-read profile, so profiled sites stay as they are.
- A key the record lacks goes straight to the prototype: the general Get would search the shape a second time.
- Reused: `literalLocals`, `literalPropertyKey`, `projectionRewriter`, `guardLiveRecord`.

Acceptance: every row of `tests/issue-9496-wide-record-key-reads.test.ts` agrees with node, programs without wide records
keep their bytes, and nothing gets measurably slower. Code quality: one reader for fused and plain reads, and the pass
stays in one module.

## Result

Base main `ed54e933e9`, 2026-12-25, 4-core cloud box, Node 25.9.

| | main | this change |
|---|--:|--:|
| tree of 9,452 nodes: read | 1.16 to 1.21 ms | 0.81 to 0.83 ms |
| the same tree: set parents and flags | 1.16 to 1.22 ms | 0.96 to 0.98 ms |
| the same tree: build | 2.37 to 2.41 ms | 2.33 to 2.41 ms |
| TypeScript 5.9.3 scan, parse, bind: best round of six runs, median | 1262 ms | 1280 ms |
| its module | 7,068,845 bytes | 7,076,800 bytes |
| its compile time | 137 s | 138 s |

- TypeScript gains nothing: its time is spread over calls, numbers and texts. The difference above is within the spread of
  the runs (1205 to 1292 ms on main, 1206 to 1347 ms here).
- `pnpm run check:speed` reports "same code" for Acorn (both backends) and all six Octane programs.
