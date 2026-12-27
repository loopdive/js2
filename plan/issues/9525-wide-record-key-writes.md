---
id: 9525
title: "Prepared path: an assignment to a literal key of a wide record looks at the last shape and slots first"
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
related: [9296, 9448, 9496]
---

# #9525: assignments by shape and slot instead of by hash

## Problem

A wide record (#9448) takes a new key inside the general Set: the key is searched by its hash, then the next shape is
searched among the children of the shape. A tree of 9,452 syntax nodes, written like TypeScript's, is built in 2.4 ms with
js2 and in 0.32 ms with V8 (2026-12-25, Node 25.9). In TypeScript's own scan, parse and bind the general Set took 10 % of the
time.

## Implementation Plan

The place of a literal key (#9496) also remembers the shape an object got with the key last. An assignment asks in turn:

1. the shape that last followed the object's shape, which is the constructor's next key;
2. the shape that an object last got with this key, for factories whose nodes share their first keys;
3. the two slots where the key was found last;
4. the search by hash.

| Module (`src/backend/wasmgc/program/`) | Change |
|---|---|
| `wide-record-key-writes.ts` (new) | the writer |
| `wide-record-places.ts` (new) | what reader and writer share, moved from `wide-record-key-reads.ts`: the place, its two slots, the pass over the sites |
| `wide-record-shapes.ts` | `provenAbsent`, the proof that the prototypes lack a key, for `wideAppends` and the writer |
| `operand-start.ts` | `setKeys` finds the key of an assignment, also for the compact records, which now take a value of several instructions too |

Acceptance: every row of `tests/issue-9525-wide-record-key-writes.test.ts` agrees with node, the assignments of a
constructor call the writer, programs without wide records get no writer, and nothing gets measurably slower. Code
quality: reader and writer share one skeleton and one pass.

## Result

Base: main `b820aa7d61`, which holds #9496's branch, 2026-12-25, 4-core cloud box, Node 25.9.

| | before | this change |
|---|--:|--:|
| tree of 9,452 nodes: build | 2.20 to 2.42 ms | 1.69 to 1.76 ms |
| the same tree: set parents and flags | 0.96 to 0.99 ms | 0.79 to 0.84 ms |
| the same tree: read | 0.80 to 0.84 ms | 0.76 to 0.81 ms |
| TypeScript 5.9.3 scan, parse, bind: best round of each of five runs, median | 1190 ms | 1153 ms |
| its module | 6,879,097 bytes | 6,884,640 bytes |

- `pnpm run check:speed` against that base: Acorn on WasmGC 1.03 times as fast, on linear memory equal, Crypto 1.01 times as
  long (both within the noise), the other five Octane programs same code.
- What is left of the 1.7 ms: each constructor first asks `try-initialize-fresh-three`, which always answers no for wide
  records, and then writes key by key. V8 builds such a node in one step.
