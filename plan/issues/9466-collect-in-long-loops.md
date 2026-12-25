---
id: 9466
title: "Linear memory: free what the passes of a long loop no longer keep"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: loops
es_edition: multi
goal: performance
parent: 8529
related: [8513, 8531, 9183, 9441]
depends_on: [8513]
assignee: "ttraenkler/claude-memory-release"
origin: "Project lead, 2026-12-25: free memory by proof at compile time, and build a collector in only where a program needs one."
---

# #9466 — The collector inside of a call

## Problem

The collector of #9441 runs between two calls of the host. A loop with a region (#8531) gives back all that its passes
allocated, or nothing. So a server that handles its requests in one loop, and keeps an object per request, never frees
anything. Measured with #9441, 2026-12-25, x64 cloud box, Node 22.24: 100,000 requests in one call take 1,727 MB, and the
module stops at 4 GB.

## Implementation Plan

A loop with a region already looks at its memory at the start of a pass. There, everything the loop has allocated since it
began to run lies behind one address. The callers' variables and the operands below the loop are older than that address, so
the variables of the function, the globals and the older objects are all that can lead there.

All in `src/backend/linear/`:

- `collector.ts`: collects from a given address instead of always from the beginning of the heap, and moves the local
  variables it is given. Both places use the same code.
- `memory-regions.ts`: each loop with regions remembers where the heap ended when it began. When the heap has reached the
  collector's limit and the loop allocated at least half of it, every region behind that address ends and the
  collector runs. Otherwise a loop around it does it, which can free more.
- `type-switch.ts`: the walk over older blocks now also meets the blocks of regions, which have no type.
- `tests/helpers/linear-memory.ts`: the module with its memory, shared with the test of #9441.

Acceptance criteria: the server runs in level memory in one call; neither it nor Acorn gets slower; WasmGC output does not
change; no write of a reference costs more than before.

## Result

| | #9441 | with this |
|---|---:|---:|
| Server, 100,000 requests in one call, memory of the process | 1,727 MB | 74 to 76 MB |
| the same, time per request | 14.7 to 17.7 µs | 13.5 to 13.6 µs |
| Server, one call per request, time per request | 12.9 to 13.0 µs | 13.1 µs |
| Acorn parses itself, median of three processes | 29.6 to 32.0 ms | 29.6 to 30.5 ms |
| Server module after `wasm-opt -O3` | 165,871 bytes | 166,522 bytes |
| Acorn's module after `wasm-opt -O3` | 1,840,484 bytes | 1,860,444 bytes |

- Of the 781 programs of `prepared-proving-programs.json` 97 grow: 49 with a loop that handles references by 1.0 to 2.3 KB,
  44 by about 220 bytes and 4 by less than 200. The sum goes from 4,618,074 to 4,685,065 bytes (not optimized). A loop whose passes happen to keep nothing
  contains the collector, too: a version that proved it for a loop changed nothing in these numbers and was removed.

### Checked

- `tests/issue-9466-collect-in-loops.test.ts`: 20,000 passes that leave objects in variables, globals, older objects,
  closures, maps, generators and thrown objects agree with JavaScript, and the memory stays level.
- These tests, those of #9441, #8513 and #8531, and all programs of `scripts/prepared-backend-parity.mts` (781 the same, 24 refused, 0
  different) also pass with a collector that runs almost always. Three tests of #9183 then fail: they check how long a loop
  waits for its next look, which such a collector changes.
- Acorn's corpus: 23 of 23 trees.
- Broken on purpose in eight ways (variables, globals or older objects not moved, regions left open, a region used after it
  ended, collecting always, never or too late): each time a test fails.

## Limits, and what comes next

- Recursion without a loop that allocates enough is not collected before the call ends.
- The heap still needs room for a copy of what moves (#9441).
