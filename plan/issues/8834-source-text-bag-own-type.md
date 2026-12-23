---
id: 8834
title: "Prepared path: a function's source text no longer switches off the native GC values of the whole program"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: critical
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
related: [7769, 8327, 8829]
---

# #8834: a type of its own for the bag that keeps a function's source text

## Problem

Since the merge of PR 8394 (#8327, 2026-12-23 11:29 UTC, `48cf6ead87`) most Prepared standalone programs run without
the projection of #7769 (`internalGcCarriers`: private values stay native GC references) and without everything that
builds on it: fused property reads, receiver layouts, guarded method calls, number regions.

The projection turns every `externref` into `anyref`. It returns the module unchanged where two types a cast can test
become one type. #8327 added `$SourceFunctionBag`, an object with one immutable `anyref` slot. `$BigIntObject` is an
object with one immutable `externref` slot, and every realm that holds a primitive wrapper reserves it, also without a
BigInt in the program. After the projection the two are the same type, so the whole program is left as it was.

## Measurement

Octane drivers on the Prepared path, base `3151f56d15`, 2026-12-23, node 22.24. CPU time per run, 9 interleaved rounds,
each in its own process, median (minimum) in ms. The box was busy (load 5 to 7).

| Bench | Main | With the fix | Median | Bytes |
|---|--:|--:|--:|--:|
| richards | 9.21 (7.10) | 4.91 (4.11) | -47 % | 250,806 → 247,230 |
| deltablue | 20.05 (16.27) | 13.39 (11.77) | -33 % | 308,115 → 302,939 |
| crypto | 674 (504) | 368 (321) | -45 % | 678,003 → 649,789 |
| splay | 15.19 (13.91) | 14.48 (12.64) | -5 %, within the noise | 221,919 → 217,395 |

## Implementation Plan

- `src/backend/wasmgc/program/native-realm.ts`: the slot of `$SourceFunctionBag` is `mutable`. Nothing writes it after
  `struct.new`; the flag makes the type differ from every other one-slot object before and after the projection. The
  other choice, the native string type, would come close to `$StringObject` and needs a cast in the body that fills it.
- `tests/issue-8834-source-text-bag-type.test.ts`: programs that hold both types, and a derived class's bag, are emitted
  without a conversion between `externref` and `anyref`.

Acceptance: the test fails without the flag; no runtime body changes.

## Result

Done as planned. Both new rows fail without the flag. The neighbours pass: `prepared-internal-gc-carriers` (8),
`issue-7487` and `issue-8631` (26), `issue-8327`, `issue-7981` and `issue-7756` (27). The first 40 programs of
`scripts/prepared-byte-identity.mts` are byte-identical to main; they hold no source text.

On `3151f56d15` twelve rows of `issue-7981`, `issue-7983` and `issue-7756`, which read the specialized module, fail. With
the fix nine of them pass; the three of `issue-7983` still fail.

A later type can bring the same loss back without a failing test. The projection gives up silently.
