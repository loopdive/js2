---
id: 9616
title: "a program that runs out of stack inside Map.set shifts all later entries of the Map"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: bug
area: runtime
language_feature: map-set
goal: standalone-mode
sprint: current
related: [9449, 9486, 9553]
---

# Writes that stay whole when the stack ends

A page catches the error of a program that ran out of stack and calls the program again. A write that stopped half way
stays in the program's memory. `tests/issue-9449-page-line.test.ts` failed now and then because of it: the page and the
program disagreed about the number of a text (`'one6936undefined'`).

Found by stopping a program at every single call (`tests/helpers/stopping-calls.ts`), linear memory, 1,139 places in
three rounds each: 3 wrong results a round in `Map.set`, then 6 in writes of module variables.

- `Map.set` pushed the key and then the value. A stop between the two left the keys one longer, so every later entry had
  the value of its neighbour.
- `Map.delete` cleared the value before the key, so a stop left a live entry without its value.
- On linear memory, `global.set` told the collector of the new value after the write. A stop between the two left a
  variable whose memory was given back.

## Implementation Plan

1. `realm-collection-bodies.ts`: the value goes first, the key makes the entry. The next entry cuts a value without a
   key. `delete` writes the tombstone first. Both ask `whereKeyed`, whether the values are a list of their own. The put
   casts the collection once, as its siblings do, which pays for the added step.
2. `memory-regions.ts`, `function-lowering.ts`: the value is noted before `global.set`.

## Acceptance criteria

- No wrong result at any call, in a Map, a Set, a module variable and the page's exchange.
- Map inserts and writes of module variables are as fast as before.

## Result

- The new tests fail without the changes. Undoing only the part for module variables fails the first of them.
- Best of 40 runs, four processes each, before and after, in ms: 20 Maps of 5,000 entries 5.9 to 7.2 and 6.8 to 7.0
  (WasmGC), 6.5 to 6.7 and 6.2 to 6.7 (linear). 3,000,000 writes of a module variable on linear memory 35.6 to 45.3 and
  35.7 to 45.5. The box was busy, so a difference below about 10 % would not show.

## Left open

- A stop while a Map or Set is compacted (`collection-compaction-bodies.ts`, after most entries were deleted) can leave
  entries twice and a size that is too low. Building new vectors and swapping them in would mend it.
- A stop while the hash index grows can leave an entry out of the index, so its key can be added a second time.
- The stops are tested on linear memory only: Binaryen refuses the WasmGC module.
