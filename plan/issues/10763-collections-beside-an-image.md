---
id: 10763
title: "Linear memory: a collection counts the objects the program begins with"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [9441, 10157, 10677, 10738, 10749]
---

# #10763 — Collections beside a large image

## Problem

The collector of linear memory runs at the end of a loop's pass or of a function when at least half of its work is for new
objects. The work is to read the older objects and to copy the new ones. It counted only the older objects behind the image
that the program begins with, but it reads those of the image too. With `--evaluate-start` (#10738, #10749) that image can hold
a million objects, and a function that allocated 16 MB had all of them read.

## Implementation Plan

- `src/backend/linear/collector.ts`: `#older` answers what a collection reads in front of an address, from the end of the
  literal texts on, as `#followOlder` does. `isDue` and `#inFront` both take it from there and no longer subtract by themselves.
- Garbage that stays longer goes when the host calls next, as before: the heap may double before that.

Acceptance: programs with a small image behave as before. One with a large image does not collect for less than it has to read.

## Result

A program that begins with 450,000 objects (126 MB) and builds 400,000 short lists twelve times: 440 ms, before 620 ms
(Node 25.9, 4 cores, two runs each in turns, 2026-12-31). The process took 1,028 MB, before 973 to 995 MB.
