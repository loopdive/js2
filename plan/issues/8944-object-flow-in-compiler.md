---
id: 8944
title: "Object flow in the compiler: which constructors have fixed fields, and of which type"
status: in-progress
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8869, 8839, 8857, 8899, 8904]
---

# Fixed fields, proven before lowering

## Problem

The analysis of 8869 names the type of every name in Acorn, but only the type view uses it. The compiler reads and
writes each field through a property lookup, because nothing tells it that the objects of a constructor always have
the same fields. Measured ceilings for Octane (2026-12-24, by the lane that owns it): `richards` 1,876 µs today, 87 µs
with typed fields, V8 57 to 67 µs; `deltablue` 4,527 µs today, 85 µs, V8 58 to 61 µs.

The facts have to exist before lowering, since member accesses are expanded one function at a time. The value kinds
that `prepared-value-flow.ts` finds on finished IR come too late for that, and this analysis does not fold type tests
in finished IR: one analysis for each stage.

## Implementation Plan

1. **Move the analysis** from `scripts/lib/type-view/analysis/` to `src/ir/analysis/object-flow/`. The type view
   imports it from there; there is no second copy. What it needs of the tool goes in as a parameter (`proven`).
   `engine-properties.ts` replaces reading the running engine through `node:vm`: the compiler gives the same output on
   every engine, and also runs in a browser.
2. **Analyse a start-up helper once per call.** `inheritsFrom`, `Class.create` and `Object.extend` run once at each
   call from the top of the program, so each call gets results of its own instead of one that joins them all.
3. **Tell int32 from number**: only what bit operations, integer literals and bounded loop counters give.
4. **`src/ir/program/sealed-layouts.ts`**: for each constructor its fields in the order they are stored, with a type
   each, or the reason why it has none. It also answers which layout a member access has and which function a call runs.
   Typed structs and direct calls are built on it in the Octane lane.

**Reuse:** the whole of 8869, its test programs and the check that runs each program and compares every value with the
type that is claimed for it.

**Quality criterion:** one concern per module, none above 400 lines, no import from the tool, no second analysis of the
same question.

**Acceptance criteria**

- Emitted Wasm stays the same for every program: nothing reads the facts yet.
- 0 wrong claims in the test programs, in Acorn and in a sample of test262.
- Fixed fields for 9 of 9 constructors in `richards`, 11 of 11 in `deltablue`, 9 of 9 in `crypto`, pinned by a test.
