---
id: 10967
title: Defer private local function environments past an early return
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: optimization
area: ir
goal: npm-library-support
related: [10433, 10920]
layer-budget-allow-middle:
  count: 78
  reason: "2027-01-01: New motion proof for private writes, metadata and terminal blocks. Shared the deep-use test. Reusing the earlier layout predicate would permit observable writes. Independent review found no corresponding redundant pass to remove."
---

## Problem

A function that returns a cached answer can still pay to allocate all
the helpers for a miss. In three JavaScript checks of TypeScript 5.9.3
on 2027-01-01, only 248 of 2,037 calls to getResolvedBaseConstraint
reached the arm using its nested helpers. A replay of archived IR
suggests that 3,578 closure creations there could be avoided per check.
This is a projection. The new pass must work independently of source
names and profiles.

## Implementation Plan

- Run a standalone placement pass in src/ir/passes/defer-environments.ts
  after the last environment layout decision. Leave specialization alone.
- Reuse the deep block use test from function-versions in analysis/function-uses.
  Keep a single traversal for nested buffers and terminator arguments.
- Move the fresh declaration group, with its allocation identities intact,
  only when one of two terminal arms is its sole consumer. No loops, cloned
  code, observable stores, or repeated condition evaluation.
- Check both standalone backends against JavaScript, including recursion,
  aliasing, mutable captures and observable conditions. Inspect the emitted
  allocation sites on each side of the branch. Keep the pipeline change
  small and share the existing recursive operand analysis.

## Result

On 2027-01-01, against main `b9bfd629fe78`, both WasmGC and linear
moved both allocations of a mutually recursive pair with mutable state
into the continuation. A function returned from just one arm also keeps
its name, arity, identity and mutable captures. A closure published on
both paths stays at entry. The pass neither clones nor retires any site.
The block-use traversal replaces the private version-selection helper.

A synthetic native LLVM 22 loop made 2,037 calls, with 1,789 early
returns. Its median warm time went from 6.40 to 3.05 microseconds.
All 24 alternating pairs improved. With no early return only 13 of 24
pairs improved. With all calls taking the early return the medians were
5.11 and 1.67 microseconds. Both executables were 72,848 bytes.
The linear module went from 10,015 to 10,013 bytes, WasmGC from
21,415 to 21,413 bytes. No PGO. No inference about full TypeScript
speed, build time or retained memory from this loop.

Replaying the pass on 3,424 archived checker functions after the
environment pass changed nine. All nine passed structural verification.
That replay uses a partial graph and a stub allocation registry.
The executable tests use real compiler allocation validation.
