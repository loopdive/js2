---
id: 9414
title: "What the start of a program used while compiling leaves nothing in the module: setups and caches"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: backend
goal: performance
related: [9024, 9059, 9402]
assignee: "ttraenkler/claude"
---

# What the start of a program used while compiling leaves nothing in the module: setups and caches

## Evidence

The runtime sets up each part of the realm (Array, Map, RegExp, …) when a program first needs it. Every later use asks
whether that has happened. Since #9059 the top-level code of a program runs while compiling, so many of these setups are
done before the module is written. Their code still went into the module, and could never run again. For a small
program that sorts an array that is 17 % of the module.

Since #9213 (PR 9278) the runtime also remembers the texts of the first 1,024 array indexes. What the start put there
went into the module. On linear memory it was often more than a finished start may add, so the start stayed at run time.
Three tests of #9024 and #9059 are red on main for that reason.

## Implementation Plan

**Target structure**

- `src/wasm/physical/finished-setups.ts` (new) is a pure function over a module and the values of its globals. Both
  backends ask it, each with its own way to read a global.
- A function is a finished setup when it does nothing but read globals until it returns, with the values that the globals
  have after the top-level code, and when nothing that stays in the module can write these globals. What a setup that
  stays stores counts as such a write.
- Its body becomes empty. The passes that follow drop everything that only it reached.
- A type can have the role `cache` (`record-roles.ts`), like the other roles that a backend reads off a type: its
  elements can be made again, or are null. Both readers of a finished start (`started-heap.ts`, `live-heap.ts`) take
  them for null. `IndexTexts` is the first such type.

**Acceptance criteria**

- Smaller modules, no change in what a program computes, no slower program.
- One test row for each reason to keep a setup.
- Quality: one module for both backends, no list of setup functions by name.

## Result

Bytes after `-O4`, against main `ae769a7e0` (2026-12-25):

| Program | linear memory | WasmGC |
| --- | ---: | ---: |
| `split` of a text | 56,530 → 52,016 | 42,033 → 39,079 |
| a Map that grows | 84,517 → 72,083 | 57,809 → 50,200 |
| `sort` and `Math.max(...a)` | 131,324 → 109,010 | 88,159 → 74,688 |
| a class and array methods | 70,054 → 64,352 | 51,699 → 47,145 |
| `JSON.stringify` at run time only | 87,750, same | 66,344, same |

The texts of indexes, before `-O4`: `Array.from({ length: 2000 }, (_, i) => "item" + i).join().length` takes 69,296 bytes
instead of 93,038 on linear memory, where its start is done now, and 48,545 instead of 76,968 on WasmGC.

CPU time against main, paired, median and 95 % interval (x64, Node 25.9). No program is slower:

| Program | linear memory | WasmGC |
| --- | ---: | ---: |
| crypto | −1.9 % [−3.7 … 3.0] | −0.2 % [−1.8 … 1.8] |
| raytrace | −1.1 % [−4.5 … 0.8] | −3.6 % [−5.6 … 0.9] |
| richards | 0.2 % [−0.9 … 0.7] | 0.6 % [−0.6 … 1.2] |

A build from before #9403 got 23 % slower in crypto on WasmGC. V8 inlines less where fewer than half of the functions of a
module are small, and the finished setups are small functions. Since #9403 a module always has enough of them.

## Not covered

- A setup that only the program's functions need is not done while compiling, so its code stays. Running all setups that
  a program can reach while compiling would remove more.
