---
id: 7704
title: "Prepared path: remove the deeplyFrozen WeakSet cliff (one entry per frozen prepared object)"
status: in-progress
created: 2026-12-02
updated: 2026-12-03
priority: high
feasibility: hard
reasoning_effort: max
horizon: s
sprint: current
task_type: performance
area: ir
goal: ir-full-coverage
related: [7695, 7380, 7684]
---

# Prepared path: remove the `deeplyFrozen` WeakSet cliff

## Problem (measured)

Measured by the #7695 lane on 2026-12-02, `origin/main` `d93a7ae7`, Node 22.23.5, 4 cores; probe `.tmp/acorn-ir.mts`
(acorn 8.16.0 as a script, cut after N top-level statements, `compile()` of `src/test262/test262-prepared-entry.ts`,
`target: "standalone"`, `JS2WASM_VALIDATE_PREPARED` unset). Write-up: issue #7695 (on branch
`claude/inspiring-gates-0vbz2g-7695`), term 4.

- `src/ir/program/data.ts` kept `const deeplyFrozen = new WeakSet<object>()` holding every object `immutableCopy`
  returned and every object `freezePreparedIrRuntimeValue` froze. At N=300: 3.8 M adds, 25 M `has`, at least 1.9 M
  entries alive at the end.
- V8 object identity hashes are 21 bits, so a weak table past about 2 M keys collides: `has`+`add` of a fresh object
  costs 0.9 µs at 1 M entries, 5.1 µs at 2 M, 28 µs at 4 M (micro-benchmark). `immutableCopy` self time is 2.8 s at
  N=200 and 66.7 s at N=300; this cliff is why the full 421-statement script does not finish in 20 minutes.
- `copyChildren` also wrote every copy into `nativeCollectionBrand.cache`, a second WeakMap of the same population,
  read only when `preparedValidationEnabled()`.
- Cumulative adds by kind at N=200 (2.6 M): arrays 553k; Wasm value-type leaf records ≈470k; `{name,type,mutable}`
  161k; recipe rows and `reserve` steps 73k each; `{declarations,reservationSteps}` 32k (backend resource recipes are
  re-declared and re-frozen on every check).

Measured in this lane (2026-12-02, base `4a72c98d`, N=60, call sites counted by instrumentation, not committed): the
table answered 1.38 M `has` in `immutableCopy`, 1.58 M in the identity shortcut of `preparedIrDataMismatch`, 2.0 M
through `isDeeplyFrozenPreparedIrValue` (the settled verdicts' `isImmutable` walk and the provider census' role index)
and 0.13 M in `freezePreparedIrRuntimeValue`. The copies come almost all from `freezeNativeResourceRecipe` (12,334
calls), `declareNativeStringOutputResources` (10,739) and `numberFormatRadixSupportDeclarations` (1,227).

## Implementation Plan

Direction (lead, binding): not a memo or a cleverer cache, but the #7380 step 5d removal: data hygiene is category b,
"freezing stays once, where the program is produced", prepared data is passed on by reference.

**Target module**: `src/ir/program/data.ts` only. No caller changes.

**What replaces the table**: the fact the table recorded is already a property of the data. Every producer of
prepared data freezes bottom-up (`copyChildren` freezes each child copy before its parent; `freezePreparedIrRuntimeValue`
freezes after the children's walk), so a frozen array or plain record, or a genuine frozen collection, is the root of a
deeply frozen tree. `isDeeplyFrozenPreparedIrValue(value)` keeps its name and contract and answers by that shape
(`Object.isFrozen`, array/record prototype or null, or `preparedIrFrozenCollectionMembers`) instead of by membership.
Its readers (`immutableCopy`, the identity shortcut of `preparedIrDataMismatch`, the settled verdicts in
`src/ir/program/settled-verdict.ts`, the census role index) are unchanged.

**What it removes**:

- `const deeplyFrozen = new WeakSet<object>()` and its two `add` sites;
- the `settledShapes` bookkeeping of `freezePreparedIrRuntimeValue` (it only decided which visited objects to add);
- the `nativeCollectionBrand.cache` write in `copyChildren` (the cache stays, filled only by the validation-only probe
  in `hasNativeCollectionState`).

`freezePreparedIrRuntimeValue` is the in-place freezer: it no longer stops at already-frozen objects (some producers,
e.g. `prepareWholeProgramRuntimeManifest`, freeze a root shallowly and rely on this walk to freeze the children; the
N=60 probe saw two such roots), only at objects it visited in the same call. Its walk is linear per call (155k nodes at
N=60 against 129k table queries before).

**What it reuses**: `preparedIrFrozenCollectionMembers` (the collection brand + exact prototype check that already
exists); the prototype rule is the one `isImmutable` in `src/shared/contracts/settled-verdict.ts` applies per node.

**Trust change, stated**: a frozen data-shaped root is no longer re-proved to have deeply frozen data children. A
producer that freezes a parent over a mutable or executable child would now have that parent passed by reference
and counted as settled. That is the #7380 model (the compiler's own data is not re-authenticated on the production
path). Evidence that no producer on the measured path does this: an instrumented N=60 run compared the table's answer
with the shape answer at every query; every query where only the shape said "deeply frozen" was confirmed deep by a
full walk at the copy, compare and settled-verdict sites (1.2 M + 0.17 M + 1.0 M queries, 0 shallow); the only
shallow roots were the two inside `freezePreparedIrRuntimeValue`'s own walk, which it still descends into.

**Tests**: none leave. No test pins the table; behaviour tests run with validation on.

**Code-quality acceptance**: `data.ts` shrinks; no new module, no new collection, no new export; no caller edited.

## Acceptance

- No weak or strong collection holds one entry per frozen prepared object on the production path (validation off).
- `npm run -s check:prepared-bytes` output identical to base (file-copy A/B in this worktree).
- Acorn prefix binary sha1 identical: N=200 `5f63db74cb0f`, N=300 `247196953771`.
- Typecheck, the ratchet gates, and the tests that import `data.ts`' freezers, run with validation on.
