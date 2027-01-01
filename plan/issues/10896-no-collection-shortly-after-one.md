---
id: 10896
title: "In a large heap a function that ends does not collect shortly after another collection"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: high
task_type: performance
area: native
goal: performance
sprint: current
related: [10157, 10793, 10814]
assignee: "loopdive/claude-tsc"
layer-budget-allow-output:
  count: 8
  reason: "2027-01-01: the question is new; it stands in the one function that decides, in place of the limit that always collected"
---

# In a large heap a function that ends does not collect shortly after another collection

## Problem

Above 1 GB a function that ends always collected what it had allocated, if at least half of the work was for new objects. `tsc` 5.9.3 as
a native program over `src/wasm/model` of js2 (very large types) collects seven times, which takes 3.0 of 16 s (each collection timed
with a debugger, 2027-01-01). The last one begins 10 ms after the one before has ended: the heap is 1,587 MB, of which 1,578 MB were in
use just now. It takes 0.55 s, and then the program ends.

## Implementation Plan

- `src/backend/linear/collector.ts`, `#isDueAfterResult`: above `SAFE_LIMIT` a function leaves its garbage until the heap has grown by
  half of what the last collection of any kind left, or by half of the addresses that are left. Below it the rule of #10814 stays.
- Acceptance: the memory bounds of #10157, #10017, #10677, #10763, #10793 and #10191 hold; no second function that decides.

Tried and dropped: the same question for small heaps. A function whose loop collected just before its end then leaves everything that it
has built, and twelve such functions in a row take 900 instead of less than 200 MB (#10157).

## Result

Measured by changing the two places in the finished native program so that they answer as the new rule does (`tsc` 5.9.3, trained, two
runs each in turns, 2027-01-01):

| program | before | after | memory before, after |
|---|---|---|---|
| very large types | 15.58, 15.63 s | 15.06, 15.06 s | 2,467 MB, 2,467 MB |

A program over 675 files never has 1 GB in its heap and is not concerned.
