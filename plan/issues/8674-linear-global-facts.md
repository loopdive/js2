---
id: 8674
title: "Linear memory: retain allocation types when reading immutable globals"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
complexity: S
feasibility: easy
reasoning_effort: high
task_type: performance
area: backend
language_feature: objects
es_edition: multi
goal: ir-full-coverage
parent: 8379
related: [8381, 8427, 8445, 8647]
depends_on: [8445]
origin: "Project lead request to preserve proven layouts across the Acorn parser"
---

# Retain allocation types when reading immutable globals

## Problem

The linear backend has already built a record before it lowers a read of a
constant global. Widening that record to a nullable base type discards both
its concrete type and its non-null guarantee. In the local combined build,
5,737 static strings carry a wider declared type. The optimized Acorn parse
still compares a word at a fixed address with the string type number
814,166 times.

## Implementation Plan

- Keep the type produced by the initializer in the static image before
  converting it to the declared carrier. In `src/backend/linear/module-lowering.ts`
  give immutable bindings the corresponding type and non-null fact.
- In `src/backend/linear/function-lowering.ts` pass those facts to the existing
  operand stack. Reuse its cast and subtype checks. Do not duplicate the
  initializer evaluator or make field values constant.
- Compare reads and writes with WasmGC, including a replaced global, a null
  binding and a failed sibling cast. Inspect the emitted load count for both
  fixed and replaceable bindings in `tests/issue-8674-linear-global-facts.test.ts`.
- Check the warm Acorn self-parse against the identical control, the direct
  compiler and V8. Check exact ASTs, tokens, API calls and mutations. Keep
  compiler time and binary size separate from parse time.

The target structure and its acceptance criterion stand in [8647](8647-linear-private-type-tags.md),
which lands together with this issue.

## Verification

A non-null reference produced by the static image now supplies the existing
operand proof on an immutable global read. Later initializers still see the
declared carrier. Mutable bindings never inherit this proof.

TypeScript and 205 tests in nine files passed. The new cases check a direct
null test, mutable data, a replacement that invalidates a cast, and a
sequence behind a general reference. Both a record field and the sequence
length need just one load when their allocation is proven.

With O4 the Acorn module shrank from 2,707,020 bytes on the parent to
2,700,221 bytes. One self-parse issued 35,735,469 i32 loads, down from
36,603,264. All 23 ASTs, 41,890 tokens, two API cases and three changes of
input and seven mutations matched native Acorn. The warm self-parse of
Acorn 8.16.0 as an ES2025 module on Node 25.9.0 took 19.7473 ms versus
19.9069 and 20.0248 ms for the two identical controls, 4.0227 ms on V8
and 73.7789 ms on the direct path. The paired effect was −1.13% across
eight groups with a 95% bootstrap interval of −2.28% to −0.90%.

In a separate local integration with the profiled passes, the change saved
14,497 bytes and 868,760 i32 loads. The median paired warm time fell 1.65%
across eight groups (95% bootstrap interval for the change, −2.20% to
−0.41%). The raw Acorn and mutation binaries produced by the final patch
matched the measured prototype byte for byte. These numbers include other
open branches and do not describe main.
