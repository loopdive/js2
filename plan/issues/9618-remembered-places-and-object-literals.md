---
id: 9618
title: "Reads and writes of literal keys remember where they found the key, and object literals are made in one step"
status: in-progress
sprint: current
created: 2026-12-25
updated: 2026-12-25
assignee: ttraenkler/typescript-compile
priority: high
horizon: m
complexity: L
feasibility: hard
reasoning_effort: high
task_type: performance
area: codegen
language_feature: objects
goal: performance
related: [9448, 9496, 9359, 9360, 9602]
---

# #9618 — Remembered places and object literals

## Problem

In the compiled TypeScript 5.9.3 compiler about a quarter of the time is property access (perf on Node 26, 2026-12-25).
#9448 gives objects of constructors a shape and #9496 lets a read remember a slot. Keys an object lacks, objects that are
no wide records (`Array.isArray`), writes, and object literals still take the general way.

## Implementation Plan

| Module in `backend/wasmgc/program` | Content |
|---|---|
| `wide-record-places.ts` | what one place in the code remembers, and the guards; all places start again after 4,096 memories and one more for each, because a memory keeps objects alive |
| `wide-record-key-reads.ts`, `wide-record-key-writes.ts` | the read and the write of a literal key by its place |
| `wide-record-sites.ts` | finds the accesses, the last pass |
| `record-literals.ts`, `wide-record-literals.ts` | an object literal becomes a record with its shape at once |

## State

Paused 2026-12-25 23:20Z, because no new pull request is to be opened. This branch is the measuring tree: main 552b9ba5a, the
heads of PRs 9336 (on main since), 9356, 9362 and 9363 of that hour, #9360, #9602 and this issue. It is not meant to be merged:
when 9356 and 9362 are on main, take the files above to a fresh branch.

- TypeScript, a round of 7 programs on Node 26: 1.78 s before places and arrays with gaps, 1.58 s with them; Node 0.49 s.
  Object literals gave about 3 % on Node 22. All 7 programs as Node.
- 46 of 47 comparison programs as Node; the other differs in an error text, as before.

### Open

1. **The start does not run at compile time any more** with places: `ConstantObjects.write` in
   `backend/wasmgc/startup/constant-objects.ts` answers false for the heap of 77,628 objects, so the module starts at run
   time and is 28.5 instead of 23.8 MB. Small programs start as before.
2. Memory of a process after six rounds is 0.85 GB, 1.4 GB without starting the places again, 0.5 GB without places.
3. No tests yet, and those of #9448 and #9496 were not run with places. `tests/issue-9359-record-sites.test.ts` is to be ported.
4. The constructors of nodes, symbols and types still set one property at a time (`dynamic-fresh-ordinary-record.ts` knows
   groups of three and five).
