---
id: 9772
title: "Initialize consecutive class fields in a known property table"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: class
goal: performance
---

# Initialize consecutive class fields in a known property table

At 38b896af52d16 the dynamic Hono 4.12.16 route registration benchmark
has 19 calls to define-element-data in one field initializer. The first
12 use constant values. The data descriptor body accounts for 21.94% of
exclusive samples on WasmGC and 14.87% on Linear in one profile each.

## Implementation Plan

Use the same pass, key proof, table builder and fresh entries as object
literals in src/backend/wasmgc/program/literal-tables.ts. Supply the
resolved element definition from src/backend/wasmgc/program/native-realm.ts.
Batch distinct literal names with plain data attributes and inert
initializers only when the receiver is proven ordinary and empty.
Preserve private slots, order, inherited setters, and the original sequence
of definitions for every miss. Keep layout construction shared between
the two backends. Measure full dynamic package operations, compare against
V8, and test observable state and exceptions on both backends.

## Implementation and verification

The shared pass collects 4–32 consecutive public fields. It installs the
property table only on an empty ordinary receiver at initial capacity.
The original calls handle a miss. Programs eligible for cached receiver
views keep the normal definitions so prototype proofs are retired.

tests/issue-9772-ordinary-field-definitions.test.ts compares both backends
against Node and checks table selection with and without a large prototype.
The 64 paired dynamic Hono comparisons per target reduced warm time by
20.19% on WasmGC and 18.41% on Linear, at a cost of 1,262 and 1,782 bytes
respectively. Both Redux outputs stayed byte-identical.
