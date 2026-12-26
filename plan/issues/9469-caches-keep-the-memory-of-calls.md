---
id: 9469
title: "Linear memory: what a property site remembers keeps the memory of a call"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: high
task_type: bug
area: codegen
language_feature: classes
goal: performance
related: [8857, 9352, 9449]
---

# #9469 — A program with compact records never gives back the memory of a call

## Problem

Since #9352 a program with linear memory gives back what crossed the boundary once the call is over. A program with a class
that sets two fields does not: 2,000 calls of `(s) => s` with 16,384 units grew it by 64 MB.

Such a program has compact records, and with them site caches: a property site remembers the object of a module variable and
one of its cells, or a shape, its prototypes and a cell. A site is older than any call. When it was filled with an object of
the call, that object, and with it all memory of the call, had to stay. Each call has such objects: the table of the bridge
lies in a module variable, and a class or a prototype can be made in a call.

## Implementation Plan

- A cache need not keep anything. The new role `cache` (`src/wasm/model/record-roles.ts`) says so of a record type, and
  `record-site-cache.ts` gives it to the sites. WasmGC ignores it.
- Module: `src/backend/linear/weak-records.ts` knows the caches. A write into one does not count as a write into something
  older. Instead the cache joins a list, and when memory is given back, the caches in it that refer there lose their
  references. `memory-regions.ts` keeps deciding when that is.
- The list is linked through one more word per cache, so nothing can overflow. The next outermost region empties it. It is
  walked only when a cache was written since the region began whose memory goes, so filled sites cost a long call nothing.
- Reuses the regions and the layouts; `addressOf` moves out of `memory-regions.ts`, because both need it, and
  `Layouts.references` replaces the same list in `live-heap.ts`.
- Accepted when: memory stays the same over 1,500 calls also with a class made in the call, no site is lost, WasmGC output is
  byte-identical, and no program of the speed guard gets slower.

The second review found no wrong answer. Its findings are fixed: a test that fails when caches keep references to freed memory,
the walk of the list per pass of a loop (5,000 filled sites made such a loop 2.5 times as slow), the duplicated list of
fields, and a `cache` made at run time is refused.

A first version stopped remembering the objects of variables that more than one function writes. The review showed that this
hit ordinary constants of programs with 15 or more variables (reads 1.4 to 2.6 times as slow) and left the leak through the
prototypes open. It is gone.

## Result

Node 25.7, 2026-12-25, on 2692cc35a8:

| 16,384 units per call, linear memory | Before | Now |
|---|---|---|
| `(s) => s`, 1,500 calls | 17 → 50 MB | 17 → 17 MB |
| an object of a class made in the call | 48 MB after 1,000 calls, 112 after 3,000 | no growth |
| a text on the prototype of a record | 48 MB after 1,000 calls, 112 after 3,000 | no growth |

- Reads through a module variable, best of 7: 4.7 to 6.6 ns before, 5.6 to 6.6 now on linear memory; same bytes on WasmGC.
  A module on linear memory with sites gets 0.3 KB larger.
- Speed guard (`node benchmarks/speed-guard/run.mjs --base 2692cc35a8`): the same code for Acorn on both backends and for all
  Octane programs. It has only Acorn on linear memory, which has no such caches; the reads above are the measure there.

Tests: `tests/issue-9469-caches-keep-no-memory.test.ts`.
