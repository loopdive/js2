---
id: 9441
title: "Linear memory: free what a program no longer keeps from one call of the host to the next"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-25
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: objects
es_edition: multi
goal: performance
parent: 8529
related: [8513, 8531, 9183, 9205, 9352]
depends_on: [8513]
assignee: "ttraenkler/claude-memory-release"
origin: "Project lead, 2026-12-25: free memory by proof at compile time, and build a collector in only where a program needs one."
---

# #9441 — A collector for what stays between two calls

## Problem

A call from the host gives back all it allocated, or nothing (#8513). A program that keeps one object per call therefore
keeps the garbage of every call. Measured on main e2e8a41cca, 2026-12-25, x64 cloud box, Node 22.24:

- A small server (parses a request, keeps a session and a log of fixed length) stops after 256,903 requests at 4,278 MB.
  About 0.35 MB of that is in use.
- Octane's splay grows by 2.35 MB per run.

## Which objects die where

Measured the same day with every allocation, write and frame of a program recorded. Percent of the allocated bytes:

| Program | die in their function or its pass | die in a caller | die later in the call | outlive the call |
|---|---:|---:|---:|---:|
| Acorn parses itself | 19 | 0 | 81 | 0 |
| raytrace | 75 | 9 | 17 | 0 |
| deltablue | 45 | 0 | 55 | 0 |
| richards | 25 | 0 | 71 | 4 |
| splay | 20 | 0 | 4 | 76 |
| js-yaml | 45 | 33 | 23 | 0 |
| server, one request | 80 | 9 | 3 | 8 |

Hardly anything outlives a call, but what does blocks everything else. That is the first thing to solve. The other columns
are for locals and regions, in issues of their own.

Counting references was not chosen: one parse of Acorn writes 764,968 references for 127,102 objects, and each write would
pay. Between two calls no function is active, so a collector finds every reference without help from the compiled code.

## Implementation Plan

All in `src/backend/linear/`.

- `collector.ts` (new): copies what the globals and the static objects lead to behind the top of the heap, moves the
  copies down to where the heap begins and clears the rest. It runs before a call, when the heap has doubled since the last
  time and grown by 8 MB at least. Static objects do not move.
- `kept-objects.ts` (new): whether a call can leave an object behind that a later one sees. If not, the module gets
  neither the collector nor the test of a region: its memory goes with the call, also with one that throws.
- `type-switch.ts` (new): one jump by the type number of a block, for the two functions that depend on the type.
- `bump-allocator.ts`: the test for room and the growth of the memory become functions that `__alloc` and the collector
  share. `live-heap.ts` and the collector share the references of a record (`record-layout.ts`) and the types by number.
- A module that hands references to its host gets no collector: an address the host holds must stay what it is.
- Programs whose exports take any value hand out numbers, not addresses (#8980), so they get one. `host-regions.ts` runs it
  before the calls that carry values, never between them. Since #9168 the page can also call the program while another
  call waits for the page, whose variables the collector cannot see: `host-services.ts` counts the waiting calls in
  `CALLS_WAITING` (`page-abi.ts`), and nothing is collected while there is one.

Acceptance criteria: the server runs in level memory; Acorn is not slower; a program that keeps nothing is neither slower
nor larger; WasmGC output does not change; no code in functions of the program itself, only in the entries a host calls.

## Result

| | main | with the collector |
|---|---:|---:|
| Server, 200,000 requests, memory | 3,339 MB | 42 MB |
| Server, time per request | 15.1 to 15.4 µs | 14.3 to 14.4 µs |
| Acorn parses itself, median of 110, five processes | 29.4 to 29.9 ms | 29.0 to 29.7 ms |
| Acorn's module after `wasm-opt -O3` | 1,824,857 bytes | 1,840,484 bytes |
| 781 programs of `prepared-proving-programs.json`, sum | 4,616,575 bytes | 4,616,160 bytes |

- Of the 781 programs 4 get the collector and grow by 743 to 1,629 bytes. 24 keep nothing and shrink by 222 or 228 bytes.
  The others allocate nothing in a call.
- splay keeps a tree of about 93 MB. One collection takes 275 to 300 ms there, once in about 79 runs of 2.3 ms.
  Without it the program stops when the 4 GB are full.

Programs that exchange strings and objects with JavaScript, after the merge of #9352 (main 954f8c6c3a, 2026-12-25): 100,000 calls
that each hand over an object with 1 KB of text, of which the program keeps the newest five.

| | main | with the collector |
|---|---:|---:|
| Memory at the end | 304 MB | 16 MB |
| Time per call | 12.0 and 13.9 µs | 10.7 and 10.2 µs |
| `(v) => v` with a short text, fastest of seven | 1.42 and 1.46 µs | 1.41 and 1.53 µs |
| Module of `(s) => s.length` after `wasm-opt -O3` | 180,934 bytes | 183,194 bytes |

The bridge keeps its table of values in globals, so each such program counts as one that keeps something and grows by 1.2 %.

### Checked

- `tests/issue-9441-linear-collector.test.ts`: 4,000 random calls on globals, closures, classes, maps, sets, iterators,
  generators, cycles and kept exceptions agree with JavaScript.
- A review found that a program that keeps nothing could begin a call with the region of a loop that the last call had left
  through a caught exception or a call in tail position. Its bookkeeping then wrote into new objects. Each call now
  begins without a region, and both ways have a test that fails without that.
- The same tests, those of #8513, #8531 and #9183, all programs of `scripts/prepared-backend-parity.mts` (781 the same, 24
  refused, 0 different) and Acorn's corpus (23 of 23 trees) also pass with a collector that runs before almost every call.
- Broken on purpose, once without the elements of sequences and once without one field: the tests fail.

- Values that cross: a test in which the page calls the program while objects are only in the variables of a waiting call.
  Without the counter it traps. The tests of the bridge, the page, the timers and WASI pass with a collector that runs
  before almost every call; the two that fail (#8932, #9300) fail on main as well.

After the merge of PR 9356 (bb68c2e119, 2026-12-25), which brings the lists of free blocks (#9205) and the caches (#9469):

- A program that keeps nothing begins each call without free blocks. They lay in memory that had gone with the last call, so
  a new record could share its place with a new array. A test fails without that.
- The lists need no care in `__collect`: a region begins right behind it and empties them.
- The collector empties caches, as the end of a region does, so they keep nothing alive. A test fails without that.
- The parity script (782 the same, 23 refused, 0 different), Acorn's corpus (23 of 23), also with a collection for every
  256 KB, and the tests of #8381, #8513, #8531, #9024, #9183, #9352 and #9469 pass. One test of #9205 wants less than 100 MB
  and gets 125 MB; it fails on PR 9356 alone, too (112 MB, since PR 9336). Times and sizes above are from before this merge.

A second review with fresh context (2026-12-25) wrote random programs with weak maps, iterators, views and more, which agree
with JavaScript also with a collection before almost every call. It found, now fixed and tested: with more than 1 GB in use
the next collection came only after 2 GB, where none can run any more, and a program with a variable `__calls_waiting` did not
compile.

Since #9543 a module exports readers for what it throws, and their parameter is a reference. JavaScript only hands the value back,
so such a module still counts as one with a numeric interface. The entries of the readers collect nothing, because the
collector does not know that value; a test fails without that. Where no call can throw, the readers do not count as code
that keeps something.

After the merge of main on 2026-12-26, where a program that ran out of stack must stay usable (#9616):

- The stack could end in the middle of a collection. The objects were half moved then, and every later call trapped. The
  collector's own calls have a fixed depth, so it now tests first whether 256 calls inside each other fit, and stops the
  program before anything has moved. The new test calls a program again and again where the stack is full; it fails
  without that. The test takes 0.1 µs, once per 8 MB at most. The optimized code of V8 14.1 needs the room of 80 to 96 such
  calls, its first compiler's that of fewer.
- JavaScript printed what a program had logged (#9396), or ran the jobs after a timer (#9257), before it read the error that
  the program threw. Both call the module, and the error was gone when that collected: "The program threw a value that
  JavaScript cannot read". Both now read the error first, with a test for each.
- The host's source of random numbers (#9387) may not call the program, like its clock.

## Limits, and what comes next

- One call that takes the heap above 2 GB ends the collections for good, even if it keeps little: the copies have no room.
- If the page's import throws, which it does only on a full stack or for an error it cannot describe, the call counts as
  waiting forever and nothing is collected any more. The program then runs as without a collector: 60 calls that leave
  100,000 objects each end at 50 MB before that and at 1,008 MB after it.
- An embedder's clock must not call the program (`host-time.ts`).
- Nothing is collected inside of a call. A call that never ends needs the same for the passes of a loop.
- The heap needs room for a copy of all it holds, so nothing is collected above 2 GB. The addresses a program
  takes reach about five times what is in use (1.5 GB for 300 MB), less when that is much; 900 MB in use work.
- An exception leaves the memory of its call to the collector, or to the next call where there is none.
