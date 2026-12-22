---
id: 8339
title: "Prepared path: skip the remaining self-checks when they are switched off, and stop rebuilding the type table per reference"
status: done
completed: 2026-12-21
sprint: current
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir, backend
goal: ir-full-coverage
related: [7380, 7354, 7704]
---

# Prepared path: compile time of large harness programs

## Problem

In the full standalone IR run [50874246562](https://github.com/loopdive/js2/actions/runs/50874246562) (main 16b7a835aade,
2026-12-21), 1,891 of 48,735 rows are `compile_timeout`, almost all TypedArray files. Four sampled files were run with a
60 s limit (`scripts/ir-census/prepared-census.mts`, main f7a235c5be): three pass, one fails on BigInt. So these rows
are mostly compile speed: `testTypedArray.js` (16.5 KB) roughly doubles the compile time of the same `name.js` test.

A CPU profile of `built-ins/TypedArray/prototype/reverse/name.js` with the self-checks off (as the test262 worker runs)
shows self-checks that ignore the `JS2WASM_VALIDATE_PREPARED` switch of #7380, and repeated work:

- `observeModuleData` / `verifyDataObservation`: a full walk of the module, taken twice and verified three times.
- `requireClosureOwner`: re-compares the issued plan at every use.
- `physicalType`: rebuilds the whole flattened type table for every type reference.
- `reconcileViews`: a JSON key for every occurrence, although only selected ones are looked up.
- `stackifyMovableNestedValues`: calls `effectsOf` without its cache.
- `ownTypedIrProgramInput`: deep-copies its own private copy a second time.
- `preparedIrDataMismatch`: a `WeakMap` per call for a lifetime of one call.

## Implementation Plan

- Reuse the one switch, `preparedValidationEnabled()`. No second flag. Tests and CI keep every check (`vitest.config.ts`
  sets the switch on); only a compile with the switch off skips them, as `verifyLayout` already does.
- `physicalTypeDefinition` in `src/wasm/physical/type-layout.ts` reads one definition from the live records. No cache, so
  no invalidation.
- The other changes are local to the named functions.
- Not in scope: raising the test timeout, and the remaining cost (GC, the detached module copy, `pairOperations`).

Acceptance criteria:

1. Output bytes are unchanged, with the switch on and off.
2. The existing tampering tests give the same result as before with the switch on. (Five tests in
   `tests/issue-3518-closure-coordinate-audits.test.ts` and two in `tests/issue-3518-typed-program-preparation.test.ts`
   already fail on f7a235c5be.)
3. Code quality: no new flag, no new cache with an invalidation rule, no check deleted.

Left as is: `AllocSiteRegistry.restorePreparationData` now has one production caller, but the relocation tests pin its
identity and joint restoration. Removing it belongs to #7380.

## Result

Measured 2026-12-21 on f7a235c5be, in process, self-checks off, alternating with an unchanged checkout. User CPU time,
because the machine was loaded; wall time was too noisy to quote.

| File | Before | After | sha256 of the binary |
|---|---|---|---|
| `TypedArray/prototype/reverse/name.js` | 22.5 / 22.3 s | 15.2 / 15.1 s | unchanged |
| `TypedArray/prototype/filter/callbackfn-returns-abrupt.js` | 17.8 / 18.0 s | 14.6 / 12.1 s | unchanged |

80 files spread over the whole corpus give the same outcome before and after: 47 identical binaries, 32 identical
refusals, 1 identical exception.

How many of the 1,891 rows this recovers on CI is not known until the next full IR run.
