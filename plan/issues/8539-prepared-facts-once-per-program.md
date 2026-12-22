---
id: 8539
title: "Prepared path: value types, object-access pack and allocation registry once per immutable input"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, backend
goal: ir-full-coverage
parent: 8538
related: [7354, 7380, 8538]
---

# Facts of a prepared program once per immutable input

Child 1 of [8538](8538-prepared-compile-time.md), which holds the benchmarks and the whole table of causes.

## Problem

Measured 2026-12-22 on main `6609241946`, one `--cpu-prof` run, self-checks off, `temporalHelpers.js` with `assert.js`
and `sta.js` (73.6 s of profile):

- `deriveNativeObjectAccessRequirements`, 14.5 s. It runs twice over the same census, once for the realm and once for
  the invocation requirements. 9.0 s of it is `descriptorHalfIdentity`, which restores the allocation registry (a
  validated deep copy of the snapshot) for every accessor function, so it grows with accessors times allocations.
- `nativeAsyncCallableValueTypes`, 5.6 s. It walks a whole function body to collect the types of its values. Eight
  places ask for it. Four keep a private map for one pass, and `nativeStringOutputAbiBindings` walks the body for every
  string concatenation.

## Implementation Plan

**Structure.** One new module, `src/ir/program/prepared-value-types.ts`, next to its sibling `prepared-allocations.ts`
and in the same shape: one question, answered through `settledChecks`. That mechanism owns the lifetime (a `WeakMap` by
the input object) and recomputes for an input that can still change.

**Reused.**

- `preparedAllocationSites` in the two places of `native-object-access-requirements.ts` that restored the registry
  themselves.
- `settledChecks` for the access pack, by the census (`NativeStringValueDemands`), which is already one object per
  program and projection.

**Removed.** The private value-type maps in the invocation, ref-cell and string-output requirements, and the search
through all functions per use in the two ABI modules.

No check is dropped. A pack is still authenticated as issued, and a copy is still refused.

### Acceptance criteria

- Module bytes are equal on the proving programs, with and without `JS2WASM_VALIDATE_PREPARED`.
- The registry is restored as often for six accessors as for one.
- A function that can still change is walked at every use.
- Code quality: `nativeAsyncCallableValueTypes` has one caller under `src/ir/program/` and `src/backend/`, and no
  private map of its results is left.
