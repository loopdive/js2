---
id: 9665
title: "Linear memory: a collection between two calls leaves the older objects where they are"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: memory
es_edition: multi
goal: performance
parent: 8529
related: [8531, 9441, 9466, 9469]
depends_on: [9466]
assignee: "ttraenkler/claude-memory-release"
origin: "Project lead, 2026-12-25: free memory by proof at compile time, and build a collector in only where a program needs one."
---

# #9665 — Two generations between calls

## Problem

The collector of #9441 copies all that a program keeps, each time. A server that keeps 200,000 objects (55 MB) and hardly
changes them spends half of its time on that: 3.3 µs per request instead of 1.8 µs, with pauses of 45 to 50 ms
(x64 cloud box, Node 25.9, `wasm-opt -O3`, branch of #9466, 2026-12-26). 42 % of a pause go into moving the copies down
and clearing memory, the rest into looking at objects that did not change.

## Implementation Plan

- `collector.ts`: before a call move only what was made since the last collection there. When the heap has doubled everything
  moves, as before. A heap of less than 4 MB moves as a whole each time.
- `remembered-objects.ts`: which older objects refer to newer ones. The regions already compare the addresses at each write
  into an older object and leave the fast path for it (`#noteWrite`), so the names go into a table there, and the fast path
  stays as it is. The table is a block between the two generations. It names whole objects, each once, because a collection
  may write each reference only once.
- `collection-limits.ts`: all rules for how far the heap grows before the next collection, out of `collector.ts`.
- A collection inside of a loop uses the same table instead of looking at all older objects.
- Correct when: random calls agree with JavaScript with a heap that is large enough, also with a collector that runs before
  each call; each place that fills the table is covered by a test that fails without it.
- Quality: one way through the collector for all three kinds of collection; the table is a module of its own that knows
  nothing about types.

## Result

| | #9466 | now |
|---|---:|---:|
| Server that keeps 200,000 objects, per request | 3.3 to 3.6 µs | 1.9 µs |
| its longest pause | 47 to 49 ms | 28 to 29 ms |
| Server that keeps 500 objects, per request | 1.78 to 1.83 µs | 1.79 to 1.85 µs |
| 5,000 calls that each put 1,000 objects into one old array | 0.94 to 1.05 s | 1.05 to 1.14 s |
| Tree of up to 300,000 nodes that changes all the time, 3,000 calls | 1.45 to 1.46 s | 1.47 to 1.50 s |
| Acorn parses itself | 31.2 to 31.5 ms | 31.2 to 31.3 ms |

- Seven small programs that collect in a loop (#9466) take as long as before. A program with this collector grows by about
  500 bytes. One without grows by six bytes for each write of a reference into an element, and is no larger after `wasm-opt`.
- The program with the old array keeps all it makes, so each copy of the newer objects is in vain. Where more than a quarter of
  them stays, or more than some 16,000 older objects changed, the next collection waits until the heap has doubled, as in #9466.
  What is left is one such copy for each doubling, about a tenth of the time.
- When everything moves, the pause is as long as before.
- From 2 GB in use on there is no room to move everything, so what dies among the older objects stays. A program that keeps
  3.3 GB and makes 20 MB per call traps after 272 calls; on the branch of #9466 it cannot even keep 2.9 GB.

### Reviews

Two reviews with fresh context. The first found that an older sequence could be in the table twice, as an element and as a
whole; its references then moved twice, and `shift` after a write of an element trapped. Since then the table names whole
objects. The second found no wrong reference in 2,500 random calls per seed with four kinds of limits, but a limit that ignored
how much room is left near 4 GB. The rules for the limits are in one module now, and each leaves room.

### Checked

- `tests/issue-9441-linear-collector.test.ts`: 4,000 random calls agree with JavaScript, with 10 and with 40,000 objects that stay;
  a cache keeps nothing alive; seven ways to change an older sequence, alone and together. A test fails when one of these is
  left out: writes into objects, `fill`, copies, caches, the objects made before a loop, the test for a name that is there.
- The tests of #8381, #8513, #8531, #9024, #9183, #9205, #9352, #9441, #9466, #9469 and #9543, most of them also with a collector that runs
  before each call and with a table of 64 places.
- `scripts/prepared-backend-parity.mts` (782 the same, 23 refused, 0 different) and Acorn's corpus (23 of 23).
