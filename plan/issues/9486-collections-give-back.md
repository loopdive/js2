---
id: 9486
title: "Map and Set: removed entries give their memory back"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: bug
area: runtime
language_feature: collections
es_edition: ES2015
goal: performance
related: [7933, 8126, 8482, 9273]
assignee: "ttraenkler/claude-memory-release"
origin: "Found while building the collector for linear memory (thread 'Free memory statically, collect only leftovers'), 2026-12-25."
---

# #9486 — Map and Set: removed entries give their memory back

## Problem

A removed entry stays in the vectors of its collection as a tombstone, and nothing ever takes it out, not even `clear()`.
A Map that keeps the last 100 of the keys it gets, such as a cache or a list of sessions, grows for ever, on both
backends. No collector can help: the vectors refer to the slots. The reason was that an iteration in progress remembers
the index of an entry, so no index could change.

## Implementation Plan

- `src/runtime/wasmgc/values/collection-compaction-bodies.ts` (new): the live entries move to the front, and the vectors
  end behind them. Entries are numbered in the order they were added, and an iteration remembers a number instead of an
  index. The collection has the numbers of the entries that have moved; those added since are numbered on.
- `realm-collection-bodies.ts`: adding an entry compacts first when more than half of the entries, and more than 32, are
  removed ones. So it costs a constant time per entry. `clear()` is a compaction that keeps nothing.
- A new operation `js.object.collection-after(collection, index)` answers the place behind an entry, and
  `js.object.collection-next` takes one. `forEachEntry` and the iterators use both. Looking up, reading, storing and
  removing an entry keep using its index and do not change.

Acceptance: iterations agree with JavaScript whatever happens meanwhile; a collection whose entries come and go does not
grow; no step of Map and Set gets slower. Quality: one compaction for both causes, and only it knows the numbers.

## Result

Measured 2026-12-25 on a shared 4-core cloud box, Node 22, main 20aa2758e against this change. 9,000,000 entries come
and go, 100 or fewer stay:

| | main | with this |
|---|---:|---:|
| WasmGC, growth of the process | 128 to 256 MB | 0 MB |
| WasmGC, time, the oldest entry goes | 1,633 ms | 1,027 ms |
| WasmGC, time, all go at once | 996 ms | 641 ms |
| Linear memory, all it takes | 496 to 968 MB | 336 to 448 MB |

- On linear memory the old vectors and hash tables are garbage, which stays until the collector of #9441 is on main.
- 200 walks over a Set of 1,000 numbers, best of 40, two runs in turn with main: `forEach` 6.18 and 6.30 ms against 5.66
  and 6.12 (WasmGC), 8.51 and 9.24 against 8.82 and 8.81 (linear); `for … of` 15.56 and 14.84 against 15.41 and 14.78,
  26.93 and 26.39 against 27.14 and 26.16. Adding and removing one key 40,000 times: 1.57 and 1.60 against 1.62 and
  1.64, 2.74 and 2.70 against 2.64 and 2.64. All of it is within the noise of the box.
- Filling and reading a Map of 1,000 entries is as fast as before: 22.0 and 21.7 ms (WasmGC), 30.1 and 29.4 ms (linear).
- A program with a Map grows by about 200 to 350 bytes on WasmGC and 250 to 750 on linear memory, after `wasm-opt -O3`.
- Official tests of Map, Set, their weak kin and iterators on the IR path: 905 of 911 pass,
  on main and with this, and the same 6 fail (`proto-from-ctor-realm.js`).

### Limits

- Only adding an entry and `clear()` move entries: a collection that only loses entries keeps its vectors.
- The vectors keep the capacity of the most entries they had.
- After 2^31 additions the entries are numbered from 0 again. An iteration in progress at that moment ends early. No test
  covers it, for it takes minutes; it was tried with a build that starts numbering just below the limit.
