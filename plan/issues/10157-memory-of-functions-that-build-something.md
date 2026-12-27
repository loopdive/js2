---
id: 10157
title: "Linear memory: a function that built something large frees it when it ends"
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
language_feature: functions
es_edition: multi
goal: performance
parent: 8529
related: [8531, 9441, 9466, 10017]
depends_on: [10017]
assignee: "ttraenkler/claude-linear-primary"
origin: "Project lead, 2026-12-27: linear memory becomes the primary target. Memory in long-running programs is checked and fixed first."
---

# #10157 — A function that built something large frees it when it ends

## Problem

Linear memory frees what a loop's passes leave behind (#8531, #9466), what a recursive function leaves behind (#10017), and
everything before a call from the host (#9441). Nothing looked at what a **finished function** has built when that function
runs once, outside a loop:

```js
function report(rows) { const parsed = parse(rows); return summarize(parsed); } // `parsed` stayed until the host's next call
```

Measured on main `95f5e2ddc`, 2026-12-27, Node 22, 4 cores: a program that runs eight such phases over 1,200,000 records
needs 3,345 MB, with 2,000,000 records it stops at 4 GB. On WasmGC the same program needs 1,919 MB and finishes.

## Implementation Plan

Where a function ends, everything it has allocated lies behind one address. #10017 already collects there for recursive
functions. The functions that may have built much are found in the same place, and get a rule of their own for when it pays.

| Module in `src/backend/linear/` | Change |
|---|---|
| `memory-at-end.ts` (new) | what each function does with its memory at its end: give back, collect, collect in recursion, or nothing. Takes in `recursive-functions.ts` and `AllocatingCode.atEnd` |
| `call-graph.ts` | `callers`, which the graph already had inside |
| `collector.ts` | the rule for functions that are not recursive, beside the one for those that are |
| `memory-regions.ts` | `collectingAtEnd` passes on which of the two rules counts |

**Which functions:** those with a loop of the program that allocates, the recursive ones, and those that call one of these
and get an object from it. The last group matters: the garbage of a function is often what its callee returned.

**When it collects:** the function has allocated 32 MB, and what is new is at least half of the work, which is to read what
lies in front and to copy what the function has. New is what no collection at the end of a function has kept yet. What the
last one kept was often the result of a callee, and garbage by now, so it counts as new, too, unless it may be in the
results of this function. An older object may keep it, and then each function around this one would copy it again. So only
the first, second, fourth, eighth and so on of them do.

**Reused:** the collector, the end of regions, the exit code of #9205 and #10017.

### Acceptance

- The eight phases need less memory than on WasmGC. Acorn and Octane keep their speed. WasmGC byte-identical.
- A test for each way something can outlive such a function, and one for data that stays in use through many ends.
- The tests of linear memory also pass when every such function collects whatever it has allocated.
- Quality: no second way to collect or to end regions, and one place that says what a function does at its end.

## Found on the way: an empty array right before what moves

`__move` left objects alone whose address lies **below** the place from which on objects move. An array without elements has
its address where its block ends. When that block is the last one before that place, the two are equal, so the collector took
the array for one that moves, and wrote its new address into the old header. The next walk over that memory met a type that
does not exist and stopped the program with `unreachable`. The last static object of an ordinary program is such an array.
Main has this for collections before a call, in a loop and in a recursion. No block that moves has the equal address, because
its header comes first, so the comparison now includes it.

## Result

Node 22, `-O3`, 4 cores, 2026-12-27. Base is main `95f5e2ddc`. One run each, memory is the growth of the process.

| Program | Linear before | Linear after | WasmGC |
|---|---|---|---|
| 8 phases, 1,200,000 records | 3,346 MB, 4.5 s | **673 MB, 2.5 s** | 1,576 MB, 5.1 s |
| 8 phases, 2,000,000 records | stops at 4 GB | **1,120 MB, 4.5 s** | 1,864 MB, 8.8 s |
| 8 phases, 40,000 records | 118 MB, 0.12 s | 119 MB, 0.14 s | 141 MB, 0.14 s |
| a large result handed through six functions, 400,000 records | 266 MB, 1.2 s | 374 MB, 2.0 s | |

The last row is the cost: a program that builds more than 32 MB once and goes on using it pays for one copy. A module grows
by 500 to 1,100 bytes, Acorn by 0.8 %.

Acorn on linear memory parses its own text in 28.8 ms instead of 28.2 (medians of nine rounds in turns on a machine whose
rounds differ by 30 %, fastest round 25.6 and 25.9). Checking the size in the helper instead of in front of its call made
it 2 to 8 % slower. The other seven programs of the speed guard have the same code as before.

## Checked

- The tests of linear memory that look at memory (#8513, #8531, #9205, #9441, #9445, #9466, #9486, #9568, #10017).
- 82 test files of linear memory with a compiler that collects at **every** such end, whatever it has allocated. That found
  the empty array. What is left red there also is on main, or runs into its time limit because everything is copied all the
  time.
- `issue-9668` (one test) runs into its time limit in this container on main, too.

## Review

A review with fresh context found that the first rule copied data that an older object keeps at the end of each enclosing
function: 28 s instead of 0.5 s for a recursion through function values, 100 deep. With the rule above the program takes 1.5 s,
and a test covers it. A first form of that rule counted data once more only, and never freed an array that the helper of a
helper had filled; that has a test, too. It also found a duplicate of `returnsReference`, now in `DeclaredTypes`, a misleading
name, and tests whose data did not move; all fixed. It found no way to lose an object that is in use.

## Not part of it

With much data in use in front of a function, reading all of it costs more than the function's garbage brings. Such garbage
stays until a function around it ends, as before this change. It needs a list of the older objects that were written since,
so that a collection reads only those. That is the next step for short pauses.
