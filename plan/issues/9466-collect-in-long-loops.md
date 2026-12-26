---
id: 9466
title: "Linear memory: free what the passes of a long loop no longer keep"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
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
| Server, 100,000 requests in one call, memory of the process | 1,723 to 1,729 MB | 74 to 76 MB |
| the same, time per request | 14.6 to 15.1 µs | 13.2 to 13.3 µs |
| Server, one call per request, time per request | 12.8 to 13.0 µs | 12.9 to 13.2 µs |
| Acorn parses itself, median of three processes | 29.1 to 29.7 ms | 28.9 to 29.8 ms |
| Server module after `wasm-opt -O3` | 165,871 bytes | 167,478 bytes |
| Acorn's module after `wasm-opt -O3` | 1,840,484 bytes | 1,870,325 bytes |

This cost programs that need no collector something, which #9441 did not (no longer, see the last section):

- Of the 781 programs of `prepared-proving-programs.json` 97 grow: 49 with a loop that handles references by 1.2 to 2.2 KB,
  44 by about 220 bytes and 4 by less than 200. The sum goes from 4,618,074 to 4,693,826 bytes (not optimized). A version
  that proved for a loop that its passes keep nothing changed nothing in these numbers and was removed.
- Four small loops after `wasm-opt -O3`, median of 11 runs: one that builds a list is 13 to 15 % faster, two that allocate
  in inner loops are the same, and one that only calculates with a variable of unknown type is 1.5 to 2.5 % slower.

### Checked

- `tests/issue-9466-collect-in-loops.test.ts`: 20,000 passes that leave objects in variables, globals, older objects,
  closures, maps, generators and thrown objects agree with JavaScript, and the memory stays level.
- These tests, those of #9441, #8513 and #8531, and all programs of `scripts/prepared-backend-parity.mts` (781 the same, 24
  refused, 0 different) also pass with a collector that runs almost always. Four tests of #9183 then fail: they check how
  long a loop waits for its next look, which such a collector changes.
- Acorn's corpus: 23 of 23 trees.
- Broken on purpose in ten ways (variables, globals or older objects not moved, regions left open, a region used after it
  ended, collecting always, never or too late, a limit that stays too high in a call or between two): each time a test fails.

### Review

A review with fresh context ran 28 more programs against JavaScript, also with the collector running almost always, and
found no wrong result. It found that one call with more than 1 GB in use left a limit behind that was too high: a later
loop then had no room for the copies, and the program trapped. Now calls and loops have a limit each, a loop's limit comes
down to 1 GB when memory was given back, and it always leaves room for the copies. By hand: 2,500,000 passes after 1.7 GB
in one call trapped with #9441 alone and run now. The review also asked for a trap on unknown type numbers, which is back,
and for one shape of the variables that move.

## Limits, and what comes next

- Recursion without a loop that allocates enough is not collected before the call ends.
- Between two calls the heap still needs room for a copy of what it holds (#9441). A loop needs it only for what it has
  allocated itself.
- After a call with a high peak the loops of later calls may use up to 1 GB before they collect.

## After the merge of #9168 and #9352 (2026-12-25)

- Since then the page can call the program while a loop is running. The region of the calls that follow then begins behind
  the place where the loop did, and after a collection behind the end of the heap: the end of the call cleared memory that is
  not there. Such a region gives nothing back now (`#leaveAll`). A test in `tests/issue-9466-collect-in-loops.test.ts` traps
  without that.
- A WASI command shares the first bytes of the memory with its host. The collector begins behind them (`StaticImage.start`).
- The tests of #8513, #8531, #8917, #8920, #8980, #9168, #9195, #9257, #9298, #9314, #9352, #9441 and this issue pass, also
  with a collector that runs after a few bytes. Three expectations of #9024 and this issue on limits and memory do not hold
  in that setting, and #9183 tests the waiting times that it takes away.

## After the merge of PR 9356 and the changes to #9441 (2026-12-26)

- `pass` empties the lists of free blocks (#9205) behind a collection: a block in them may lie where the heap has ended
  since, and a new record there would share its place with the next array. A test traps without that.
- The limit before a call also stays below 1.9 GB (`LAST_LIMIT`), because that collection copies everything in use.
- The parity script (782 the same, 23 refused, 0 different), Acorn's corpus (23 of 23) and the tests of #8381, #8513, #8531,
  #9024, #9181, #9183, #9205, #9352, #9441, #9469, #9543 and this issue pass. With a collector that runs all the time, what
  fails checks waiting times, limits or run time, as before. Sizes and times above are from before this merge.

## Only where a loop needs it (2026-12-26)

Measured on the 781 programs of `prepared-proving-programs.json`: 65 of the 67 loops of a program that got a region and with
it this collector allocate in one place only, the buffer that `__decimal_from_span` needs to read a number from a text. That
buffer is dead when the function returns.

- `tidy-functions.ts` finds the functions from which nothing can stay: neither they nor what they call put a reference
  anywhere but into a new object, they return none, and no exception and no tail call passes their end. They also have no
  loop of the program and no record that is given back on its own (#9205). Such a function gives its memory back itself. For
  its callers it does not allocate, so their loops need neither region nor collector.
- `live-variables.ts` leaves out variables that a loop does not assign. They refer to what is older than the loop, so its
  regions need not look at them and the collector need not move them.

Against #9441, both with the same tests (x64 cloud box):

| | #9441 | before | now |
|---|---:|---:|---:|
| The 781 programs together, not optimized | 4,307,321 bytes | 4,382,448 | 4,285,136 |
| Programs that got larger by a kilobyte or more | | 48 | 1, whose loop may build a text |
| Acorn's module, not optimized | 2,207,758 bytes | | 2,207,549 |
| the same after `wasm-opt -O3` | 1,803,785 bytes | | 1,804,417 |
| Acorn parses itself, Node 25.9, median of five processes | 27.7 to 28.1 ms | | 27.5 to 27.7 ms |

- 591 programs grow by 4 to 39 bytes: the code that gives the buffer back, or one variable more in a function that is never
  called. In a few more a collector remains in unoptimized code that nothing calls; `wasm-opt -O3` removes it.
- Six loops that calculate with values of unknown type, optimized, Node 25.9: five within 2 % of #9441 in both directions, one 5 %
  slower. Their code for a pass is the same; what a loop does rarely lies elsewhere. A branch hint and other forms of that
  code moved the 5 % to another loop and were removed.
- `tests/issue-9466-memory-of-a-function.test.ts`: ten ways a function can end, on both backends. Broken on purpose in four
  ways (writes, results, exceptions or tail calls ignored) a test fails each time.
- A review with fresh context found three programs, written by hand in the neutral form, that went wrong with a first
  version, which admitted functions with loops and with records given back on their own: a reused older block kept a reference to memory that
  was gone, a region left open by a branch lay in such memory, and a loop's limit stayed too high after a peak. The proof
  excludes both now. Two tests cover the first two; the third would need more than 2 GB. It follows from the rule on loops.
- The tests listed above, the parity script (782 the same, 23 refused, 0 different; also with a collector that runs all the time)
  and Acorn's corpus (23 of 23) pass.

## Smaller steps (2026-12-26)

- The heap grows by 1 MB at least before a loop has it collected and by 4 MB before a call does; it was 8 MB for both. Memory
  grows by 1 MB more than it must, not by 16 MB. A collection before a call reads all that the program keeps: with 1 MB there,
  too, a small server took 1.91 µs per request instead of 1.79 µs.
- After a collection a loop tries a region again after half the wait. With the smaller step a collection always came first
  in a loop that waits for a megabyte or longer, so such a loop never noticed that its passes had stopped building something.

`wasm-opt -O3`, Node 25.9, median of at least 16 runs that take turns; memory after twelve runs:

| Program | before | now |
|---|---:|---:|
| 30,000 times `JSON.parse` and `JSON.stringify`, every hundredth object is kept | 46.6 ms, 32.4 MB | 38.1 ms, 5.4 MB |
| Cache of 1,000 entries, 200,000 reads | 58.3 ms, 57.3 MB | 56.3 ms, 4.1 MB |
| A state that is copied 100,000 times | 153.1 ms, 58.4 MB | 144.9 ms, 6.6 MB |
| Queue of 2,000 objects, 300,000 pushes | 5.3 ms, 33.3 MB | 5.2 ms, 3.0 MB |
| `map`, `filter` and `reduce` over 1,000 objects | 35.7 ms, 16.1 MB | 35.8 ms, 2.1 MB |
| Binary trees of depth 14 | 13.0 ms, 16.1 MB | 13.1 ms, 2.1 MB |
| Server, time per request, three processes | 1.74 to 1.81 µs | 1.77 to 1.78 µs |
| Acorn parses itself, three processes (steps of 1 MB for both) | 30.8 to 31.0 ms | 30.9 to 31.2 ms |

The parity script (782 the same, 23 refused, 0 different) and Acorn's corpus (23 of 23) ran before the step for calls became
4 MB, the tests listed above after it.

After the merge of main and of #9441 on 2026-12-26:

- The test for enough stack from #9441 is the first step of every collection, so it also stands before one in a loop: once
  per 1 MB there, 0.1 µs each time. A program with a loop was called about 6,000 times where the stack ends, and it found all
  of its objects afterwards.
