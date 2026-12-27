---
id: 10205
title: "Linear memory: collect what is new without reading everything a program keeps"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: runtime
es_edition: multi
goal: performance
parent: 8529
related: [9441, 9466, 9469, 10017, 10157, 10191]
depends_on: [10157, 10191]
assignee: "ttraenkler/claude-linear-primary"
origin: "Project lead, 2026-12-27: linear memory becomes the primary target. Memory in long-running programs is checked and fixed first."
---

# #10205 — Collect what is new without reading everything a program keeps

**Paused on 2026-12-27 by the project lead, not finished.** Branch `claude/linear-memory-young-objects`, on top of #10191.
No pull request yet. See "What is left".

## Problem

Each collection of linear memory reads and moves everything in use. A server that keeps 100,000 records stops for about
0.2 s each time, on WasmGC for 11 ms.

## Implementation Plan

What a collection kept is old and stays in place. The next ones move only what was made since, and read, besides variables
and new objects, the old objects that were written since then. Those are in a list.

| Module in `src/backend/linear/` | Change |
|---|---|
| `old-objects.ts` (new) | the border between old and new, the list, when a collection is due and from where |
| `written-places.ts` (new) | moves what the places in the list refer to. An element may be there twice, so its new address is odd until all are done |
| `collector.ts` | only moves objects. The three sets of rules for when to collect go to `old-objects.ts` and become one |
| `memory-regions.ts` | the check at a write that regions have also tells the list |
| `bump-allocator.ts` | releasing memory in front of the border moves the border |
| `live-heap.ts` | the state a program starts from has no marks of the list |

All old objects are read and may go once the heap has doubled, or when a function ends whose garbage is worth it.

### Acceptance

- With 100,000 records most pauses of the server are below 10 ms, and the long ones come at least five times as rarely.
- No program of the measurements below gets slower by more than the noise.
- The memory tests pass with a collector that runs all the time, also with a list of 16 entries and with all in place.
- Quality: one rule for when to collect, in one module.

## State (2026-12-27, Node 22, 4 cores)

Server, 200,000 calls after the setup: 100,000 records had 7 pauses of about 175 ms, now 30 of 7 to 12 ms and one of 0.2 s.
Acorn: nine rounds in turns, 26.1 against 26.6 ms. Size + 0.04 %.

The tests of 8513, 9205, 9352, 9441, 9466, 9469, 10017, 10157 pass in all three forced variants (thresholds of 4 to 8 KB; the
same with a list of 64 bytes; the same in place). 10191 and the new tests pass with the real thresholds.

## What is left

1. **Slower programs.** `phases` (eight times 1,000,000 records built and dropped) takes 5.8 instead of 2.3 s, `visit` (a tree
   of 1,000,000 nodes) 2.0 instead of 1.2 s. Probably because builders move everything once more every 16 MB, and because the
   ends of functions collect more often. Ideas: more new memory while most of it survives, no full collection in a loop
   whose last one freed little.
2. The server's setup with 1,000,000 records takes 5.6 s, on WasmGC 2.2 s. The first full collection after it takes 1.2 s.
3. A random program with little in use keeps 62 MB, before 25 MB.
4. The rare full collection still stops for 0.2 s at 100,000 records. Only marking in small steps would change that.
5. The timing in the third new test may be unstable on a busy machine: count collections instead.
6. An adversarial review, the amendment to ADR-0017, and telling the lanes on #8775 and "Cut test262 compile time" (its
   `#answers` in `module-lowering.ts` have to contain what the checks at writes depend on).
