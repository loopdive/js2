---
id: 10191
title: "Linear memory: free memory although more than half of the addresses are in use"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: runtime
es_edition: multi
goal: performance
parent: 8529
related: [9441, 9466, 10017, 10157]
depends_on: [10157]
assignee: "ttraenkler/claude-linear-primary"
origin: "Project lead, 2026-12-27: linear memory becomes the primary target. Memory in long-running programs is checked and fixed first."
---

# #10191 — Free memory although more than half of the addresses are in use

## Problem

The collector of linear memory (#9441) copies what is in use behind the heap and then moves the copies down. Above 2 GB
there is no room for the copies, so it gave up, and the heap grew until the program stopped at 4 GB. Below that, the copies
double the memory that the process needs for a moment.

Measured on main `95f5e2ddc`, 2026-12-27, Node 22, 4 cores: a server that keeps 3,000,000 records and replaces one with
each call stops at 4 GB. On WasmGC it runs with 5.5 GB.

## Implementation Plan

More than 256 MB move in place, and less where there is no room for copies. The work goes twice over everything that refers to an object that may move: the first time
marks what is in use in a bitmap, the second time writes the new addresses and moves the objects down.

| Module in `src/backend/linear/` | Change |
|---|---|
| `compactor.ts` (new) | the bitmap, the table with the new places, the stack of objects still to read, moving down |
| `collector.ts` | asks the compactor where much may move. The code around a collection is a loop, so that the variables come twice. `#nextCallLimit` goes: a collection before a call no longer has to come below 1.9 GB |
| `own-globals.ts` (new) | the globals of a part of the runtime. Replaces three copies, in the collector, the regions and the compactor |
| `emit.ts` | `LEAVE`, the branch out of a loop, which nine places spelled out |

**Reused:** `__follow`, which knows the references of each type, reads the objects in both rounds: `__move` answers the same
address while marking and the new one afterwards. So there is no second description of what refers to what.

**Room:** the bitmap and the table take a 43rd of what may move. The stack grows as long as there is room. Without room
for more than its first 64 KB, the marked objects are read again until nothing new is found.

### Acceptance

- A program with 3 GB in use still frees the rest, and 1.6 GB in use need no memory for copies.
- The tests of linear memory also pass when every collection moves in place, and when the stack has room for three objects.
- Quality: one description of the references of a type, one place where a collection begins and ends.

## Result

Linear memory, Node 22, `-O3`, 2026-12-27, one run each.

| Server with | Before | After | WasmGC |
|---|---|---|---|
| 1,000,000 records | 2,767 MB, longest pause 1.9 s | **1,963 MB**, 2.1 s | |
| 3,000,000 records | stops at 4 GB | **3,406 MB**, 5.6 s | 5,492 MB, 1.2 s |

Filling the store with 1,000,000 records takes longer than on that main, 3 to 6 s instead of 3: the function that fills it
ends with a collection since #10157. The pauses stay long, because each collection reads everything in use. That is the next
step.

## Limits

- With less than about 95 MB left behind the heap, there is no room for the tables of a full one, and nothing is freed, as before.
- A collection before a call used to come at 1.9 GB at the latest, now at a third of the room that is left. A program with
  1.5 GB in use and a little garbage that then allocates 2 GB in one call can stop at 4 GB where it did not before.

## Review

A reviewer with fresh context found no way to corrupt memory. Fixed: garbage near 4 GB stayed when copies had no room,
although compacting has; the stack may have had no room at all, which could take very long; the globals moved in two places;
three copies of the code for a part's own globals; names, comments; tests that would not have noticed a missing pass over older
objects. The second limit above is accepted.

## Checked

- The tests of linear memory that look at memory, as they are, with every collection in place, and with the short stack.
- Each new test fails without the part it is for: the compactor, the fallback, marking from older objects, rewriting them.
- Acorn, nine rounds in turns against the code before: 27.4 and 27.1 ms, fastest 23.0 and 23.1. 0.1 % larger.
