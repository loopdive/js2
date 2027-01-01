---
id: 10814
title: "Native tsc collects for a tenth of its time right before it ends"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [10793, 10763, 10749]
---

# #10814 — Native tsc collects for a tenth of its time right before it ends

## Problem

`tsc` as a native program over 675 files collects at the end of the function that has checked and written everything. The
heap is 663 MB then and 198 MB are in use, just above the limit of three times from #10793. The program ends right after.

## Implementation Plan

- `src/backend/linear/collector.ts`: a function that ends leaves its garbage while the heap is smaller than four times what
  is in use in front of it. The limit of 1 GB stays.

## Acceptance criteria

- The memory bounds of #10157, #10017, #10677, #10763 and #9441 hold.

## Result

Measured by changing the factor in the finished native program (`tsc` 5.9.3, built with a training run), 2027-01-01,
four runs each in turns:

| program | before | after | memory before, after |
|---|---|---|---|
| 675 files | 1.71 to 1.76 s, one of 2.32 | 1.48 to 1.58 s | 680 MB, 672 MB |

`src/wasm/model` of js2 with its types has more than 1 GB in its heap when most of its functions end. Two runs took 21.1 s
before and 22.3 s after, at different load of the machine, so they show no gain.

Tried and dropped: a first limit for loops of four times the static objects instead of twice. It leaves out the other
collection of the 675 files, but then nothing counts anew what is in use, and the one at the end comes back: 1.66 to 1.71 s
and 768 MB.
