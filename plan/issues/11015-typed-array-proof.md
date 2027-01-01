---
id: 11015
title: "A typed array stays memory of numbers although an index may be missing"
status: blocked
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: typed-arrays
goal: performance
sprint: current
related: [11014, 10773]
assignee: "ttraenkler/blood-speed"
# Trial: to be offset before a PR.
func-budget-allow:
  - src/ir/dynamic/source-dynamic-contracts.ts::programDynamicContracts
  - src/ir/dynamic/source-dynamic-provenance.ts::provenanceWith
layer-budget-allow-middle:
  count: 48
  reason: "2027-01-01: trial on top of 11014 (23 of them); to be offset before a PR"
layer-budget-allow-built-ins:
  count: 4
  reason: "2027-01-01: from 11014"
---

# A typed array stays memory of numbers although an index may be missing

Trial, not finished, paused on 2027-01-01 by the project lead. Branch `claude/typed-array-proof`, on top of
`claude/fixed-globals` (11014).

## Problem

In https://github.com/bebuu-998/rust-vs-blood-dijkstra the program reads node numbers from typed arrays and uses them as
indexes of others. An element may be missing, so the index may be `undefined`. That took the proof from all typed arrays of the
program, and the search ran on values of any kind.

## What the trial does

- A key that is a number or missing names no member of a prototype (`isPlaceKey`, asked from the object flow). So the prototypes
  count as unchanged.
- An element that is stored may be missing: the typed array then stores 0 (`isNumberOrMissing` in `numbersFor`).
- `new Uint32Array(x)` with a missing `x` makes an empty one, as with 0.

6 of the 8 groups of arrays in the program are proven then.

## Measured (Xeon 2.3 GHz, 2027-01-01, one CPU)

| | 1 route, traced | 1 route | 1000 routes |
| --- | --- | --- | --- |
| Blood 0.0.22 | 0.86 ms | 0.57 ms | 741 to 777 ms |
| js2 main 75ac40911e | 5.1 ms | 2.8 ms | 4000 ms |
| trial, `>>> 0` by hand on four reads | 3.3 ms | 1.0 ms | 1370 to 1554 ms |
| trial, all counters int32 by hand | 3.2 ms | 0.9 ms | 1018 ms |

The clock rule (11014) is not in these rows. The trial was measured before it was cut down and merged with 11014; this
branch itself has only been type-checked.

## Implementation Plan

1. `cost[v]` and `prev[node]` stay unproven: a store under a missing key makes a property with the name "undefined". Give a typed
   array that field where the program can write it, by the rule for named fields.
2. Counters without an upper bound (`size++`) stay floating point. A 64-bit word holds them while they step by constants within 2^53.
3. Take the bounds checks out where the index is proven. Ceiling measured with the Rust program: 35 % at 1000 routes.
4. Choose the smaller child of the heap without a branch: 30 % at most, overlaps with step 3.
5. Read the processor's counter for `performance.now()`: 14 to 18 % on the traced route.

Acceptance: tests for missing and named keys, for a changed prototype; the same answers as Node; code lines offset.
