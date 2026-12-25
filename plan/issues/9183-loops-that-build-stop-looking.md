---
id: 9183
title: "Linear memory: a loop whose passes build something stops looking for memory to give back"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: high
task_type: performance
area: backend
language_feature: objects
es_edition: multi
goal: performance
parent: 8529
related: [8513, 8531]
depends_on: [8531]
assignee: "ttraenkler/claude-acorn-memory"
origin: "Project lead, 2026-12-24: manage Acorn's memory ahead of time where that is provable. Measuring it showed this cost."
---

# #9183 — A loop that builds something stops looking

## Problem

Since #8531 a loop opens a region once it has allocated 16 KB, and looks at it after each 16 KB more. While a region is
open, a write into anything older takes the long way through `__region_note_write`.

Acorn's loops build the syntax tree, so their memory has to stay. Measured on main 0a98d1012 for one parse of Acorn's own
source, with counters in the lowered module:

| | with regions in loops | without |
|---|---|---|
| regions opened | 166 | 1, the call from the host |
| looks that gave something back | 1 of 251 | |
| writes that took the long way, of 765,586 | 510,707 | 3,850 |

That is 9 % of the time. The test at each pass and the code behind it cost nothing that can be measured: a build that
keeps both but is never due is as fast as one without them.

## Implementation Plan

All in `src/backend/linear/memory-regions.ts`; `function-lowering.ts` only passes the variables on.

- **Each loop has a patience:** a global with the bytes it lets the heap grow before it opens a region, 16 KB at first.
- **When a region has to stay, the loop closes it** and doubles its patience, up to 256 MB. Before, it began anew behind
  what stayed, so one was always open.
- **When a region gives something back,** the patience is 16 KB again and the region stays open, as before.
- **The bytes count from one run of the loop to the next.** A second global holds the address at which the loop tries
  again. Were it counted anew in each run, a loop that has built something once and then runs often and briefly would
  never give anything back (found in review: 4 GB instead of 144 MB). For the same reason the wait begins only when a
  region had to stay: a short run may end before its region has shown anything, and then the next run tries at once.
- **A run looks at the earliest after 16 KB of its own,** so short loops cost no more than before, and at the latest after
  its patience, also when the heap has shrunk since.
- **Reused:** closing is what leaving the loop already does (`#leave`). `#restart` becomes `#giveBack`, which only answers
  whether the memory is gone; its own way to begin anew goes away.
- **The local variable is the address the heap must reach,** not where it was, so a pass compares two values without a
  subtraction. Everything rare is in one helper: with it in the loop, `string/concat-short` was 8 % slower.

### Acceptance

- Acorn as fast as without regions in loops, within the noise.
- The benchmark programs keep their memory and their time.
- A test for each: the patience grows, falls back, is capped, is remembered between two runs of the loop, counts short
  runs together, and writes are short again after a region had to stay.
- Quality: one module, no second way to begin a region.

## Result

Measured 2026-12-25 on main ea2e96f2b, both builds taking turns, optimized with Binaryen, Node 22.

- Acorn parsing its own source, median of two rounds: 35.45 to 33.00 and 36.09 to 33.11 ms, 7 to 8 %. At best 34.43 to
  32.61 and 35.47 to 32.35 ms.
- Acorn's corpus: 23 of 23 trees and 41,890 tokens as in Node, 2 of 2 API cases.
- 24 benchmark programs on linear memory: same answers, same memory, median times 0.96 to 1.03 of before.
- 214 tests of #8381, #8513 and #8531 pass unchanged.

Known cost: a single run that keeps something in every eighth pass, and leaves garbage in the others, needs up to three times
the memory it did (352 instead of 128 MB for 480 MB allocated), because each region that had to stay makes the next one wait.

Only the linear backend is touched, so the WasmGC output cannot change.
