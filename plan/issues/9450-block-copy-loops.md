---
id: 9450
title: "Prepared path: a loop that copies the elements of a typed array is one copy of memory"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9050, 9074, 9091, 9442]
---

# #9450: loops that only copy bytes

## Problem

```js
while (i < r) { buf[start + got + i] = tmp[i]; i = i + 1; }
```

The native messaging host copies each message this way. Nothing proves that `buf` and `tmp` are typed arrays: they come
out of callbacks. So each byte is a value of any kind that is read by a key and written by a key, 40 to 90 ns per byte.

## Implementation Plan

ADR-0023, decision B: one test in front of the loop. If both are typed arrays of one element type and hold every element
that the loop touches, one instruction (`array.copy`, `memory.copy` on linear memory) copies them all. In any other case
nothing has happened and the loop runs as it was. This needs no proof about types, so it also works behind callbacks.

| Module | Change |
|---|---|
| `src/ir/analysis/copy-loops.ts` | new. Which loops only copy: from what, to what, from where, up to where |
| `src/ir/program/block-copy-loops.ts` | new. The tests, the copy and the general loop behind it |
| `src/runtime/wasmgc/values/realm-typed-array-copy.ts` | new. The body of `js.object.typed-array-copy`, for both backends |
| `src/ir/program/entry-tests.ts` | new. The tests in front of a loop and the box of a Number, moved out of `guarded-number-loops.ts`; both passes use them |
| `src/ir/analysis/steady-array-reads.ts` | the read of a variable that the loop does not write is a function that both analyses use |
| `src/ir/dynamic/source-dynamic-contracts.ts` | runs the pass in front of the one of #9050 |

- **Reused:** the slots and conditions of #9050, the element reads of #9074, the views and lengths of the typed arrays.
- **What counts as a copy loop:** the counter goes up by one, both places are the counter plus a value that stays the same,
  the end is such a value or the length of one of the two arrays, and every instruction of the loop belongs to that.
- **Where it copies nothing:** another element type (it converts), a place that is no integer or outside either array,
  a target that begins inside the source (the loop would read what it wrote), a detached buffer, any other object.
- **Lengths** end a copy only if no code of the program can give an object another `length` or delete one. A store at a
  key of any kind (`o[k] = v`) is such code, and so is any `delete`.
- **Quality criterion:** one analysis and one body for both backends; nothing about typed arrays in the pass itself.

## Result

2026-12-25, base `7306562e4d`, node 24.24.0. The framing core of the native messaging host with `read` and `write` in
memory, ms per message of 8 MiB:

| | before | after |
|---|---|---|
| linear memory | 619 | 4 |
| WasmGC | 779 | 45 |
| the source in node | 47 | |

ns for one copy of n bytes by a function that also gets ordinary arrays (WasmGC / linear memory):

| n | before | after |
|---|---|---|
| 1 | 20 / 21 | 18 / 20 |
| 16 | 317 / 336 | 28 / 18 |
| 1,000 | 18,817 / 19,816 | 50 / 28 |

A loop that copies an ordinary array, or between two element types, pays 1 to 3 ns once for the test. The module of the
host grows by 0.6 to 0.8 kB.

## Review

A review with fresh context (2026-12-25) found two wrong results, both repaired and in the tests: a counter that ended at
`-0` where node has `0`, and a `length` that was deleted or defined by a name the source does not spell
(`getOwnPropertyDescriptors` now counts as a source of such names). It also found that most programs of the first tests
never reached the copy; the tests now check that they do. Counters that are parameters or are read behind the loop came
from the review too.

## Limits

- Loops that convert the elements, count down or copy two things at once are as they were.
- Single reads and writes of an element (`x = a[i]`) are not part of this.
- The IR path has no WASI on linear memory yet (#8920), so the host itself does not run there.
