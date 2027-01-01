---
id: 10793
title: "Linear memory: no collection at the end of a function while most of the heap is in use"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [10017, 10157, 10677, 10763, 10783]
layer-budget-allow-output:
  count: 20
  reason: "2026-12-31: the rule for when a collection at the end of a function pays, and the count of what is in use"
---

# #10793 — A function that ends collects when it pays

## Problem

A function that is not recursive and has allocated more than 16 MB collects when it ends, if at least half of what the
collection reads and moves is new (#10157). New does not mean garbage. `tsc` as a native program over 675 files collects
twice at the end of a function: once after the program is read and once after it is checked. Nearly everything is in use both
times, the second time the program ends right after it, and the two take 0.25 of 2.0 s (12-31).

## Implementation Plan

- `src/backend/linear/collector.ts`: `#isDueAfterResult` leaves the garbage while the heap is smaller than three times
  what is in use in front of the function, and smaller than 1 GB. A function in a small program has little in front of
  it and collects as before.
- What is in use is counted by each collection (`#noteInUse`): all it leaves behind its start, and in front of that no more
  than before. Garbage that functions have left does not count, else the heap could grow without end.
- Refactoring: `minimum` beside `maximum`, used by `#nextLimit` too, which wrote it out.

## Acceptance criteria

- The memory bounds of #10157, #10017, #10677 and #10763 hold.
- Code quality: one rule in the function that decides, one helper that counts, no second limit beside the existing ones.

## Result

Tried first by replacing the rule in the finished native program (`tsc` 5.9.3, built with a training run), 12-31, seconds:

| program | before | after | memory before, after |
|---|---|---|---|
| 675 files | 2.03 to 2.09 | 1.77 to 1.85 | 677 MB, 668 MB |
| `src/wasm/model` of js2 with its types | 28.9 to 30.0 | 28.2 to 28.4 | 2.5 GB, 2.5 GB |

That trial took three times the heap after the last such collection as the limit. It let garbage raise the limit: 12 calls in a
row took 800 MB in the tests of #10157. So the rule here counts what is in use.
