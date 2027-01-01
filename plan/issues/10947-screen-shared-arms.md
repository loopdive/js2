---
id: 10947
title: Screen shared arms with one local classification and the cheaper rejection first
status: in-review
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
feasibility: easy
task_type: performance
goal: performance
area: codegen
related: [9564, 10823]
---

## Problem

The physical pass that shares equivalent branches already counts local
reads and writes in a single traversal. It still looks up the instruction
name twice on every row other than a local read. It also checks every
nested list before asking whether the caller needs a local the arm writes.
A failed local check already disqualifies the arm.

## Implementation Plan

Use the existing PackedCode.isLocalAccess predicate in accessedLocal.
It covers local.get, local.set and local.tee. Retain the same operand,
including local zero. In movable, compare the write set with the caller
before checking all list holders. Both checks read immutable counts.
Every candidate that survives still needs the checks for list ownership,
control flow, temporaries and incoming values.

## Verification

A local Node 25.9.0 replay reconstructed Wasm functions 39533 and 39534
(closures 15852 and 15853, 71,558 instructions) from the archived TypeScript checker Linear module
with SHA-256 `6f2ae9cfa0ac8d2f72bc17029084cee6844855fa14f7a5a371e636ef041976bf`.
The original pass and both changes together visited 1,088,825 rows across
two rounds. Opcode name lookups fell from 2,281,660 to 1,488,991 and
holder comparisons from 209,982 to 3,555. Both performed 7,505 local
comparisons and built one helper. In 24 alternating pairs the changed
pass was faster 20 times, with a median paired reduction of 13.46%.
Every unpacked function and type matched by deep comparison.

The replay starts from two already lowered bodies. It cannot establish
the savings in the entire compiler, which runs this pass before lowering.
A separate proposed early parameter limit rejected none of the 6,320
candidates, so this change leaves that limit in place.

Repeating with this branch gave 81.36 vs 72.14 ms, median paired reduction
13.07% (18/24 faster), with the same deep equality check. DeltaBlue and
NavierStokes produced byte-identical Wasm on both linear and GC targets
and passed their runtime checks without abort bodies.
