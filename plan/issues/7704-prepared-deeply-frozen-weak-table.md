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

**Target module**: `src/ir/program/data.ts`; the node-shape rule moves to the shared leaf
`src/shared/contracts/settled-verdict.ts` (`isFrozenDataNode`), which both sides already use.

**What replaces the table**: the fact the table recorded becomes a property of the data.

- A frozen array or plain record (`isFrozenDataNode`: frozen, prototype `Array.prototype` / `Object.prototype` / null)
  is the root of deeply frozen data. Every producer of prepared data must freeze bottom-up, children before their
  parent: `copyChildren` does, `freezePreparedIrRuntimeValue` does.
- A genuine `FrozenMap` / `FrozenSet` (private brand and exact prototype) carries one private bit, `#membersFrozen`
  on their shared base `FrozenCollection`, set only by the two producers that establish it: `copyChildren` after it
  built the collection from copied members, and `freezePreparedIrRuntimeValue` after its whole walk froze them. A
  `preparedIrReadonlyMap` of live members keeps the bit false, is not trusted, and is copied, as on base. This is one
  bit on each collection, not a table: an O(1) read, where reading the members (`[...map].flat()`) was O(size).
- `isDeeplyFrozenPreparedIrValue(value)` keeps its name and its readers (`immutableCopy`, the identity shortcut of
  `preparedIrDataMismatch`, the settled verdicts in `src/ir/program/settled-verdict.ts`, the census role index).

**What it removes**:

- `const deeplyFrozen = new WeakSet<object>()` and its two `add` sites;
- the `settledShapes` bookkeeping of `freezePreparedIrRuntimeValue` (it only decided which visited objects to add);
- the `nativeCollectionBrand.cache` write in `copyChildren` (the cache stays, filled only by the validation-only probe
  in `hasNativeCollectionState`);
- the second copy of the node-shape rule: `isImmutable` in the shared leaf and the predicate both call
  `isFrozenDataNode`; `preparedIrFrozenCollectionMembers` and the predicate both call `genuineFrozenCollection`.

`freezePreparedIrRuntimeValue` is the in-place freezer: it no longer stops at already-frozen objects (some producers,
e.g. `prepareWholeProgramRuntimeManifest`, freeze a root shallowly and rely on this walk to freeze the children; the
N=60 probe saw two such roots), only at objects it visited in the same call. Its walk is linear per call (155k nodes at
N=60 against 129k table queries before).

**Producers fixed to freeze bottom-up** (F3 of review round 1): `freezePlan` in `src/ir/program/abi.ts` left the
callable `signature` record unfrozen inside a frozen intent; the three `borrowing` records in
`src/ir/prepared-component-dependencies.ts` were unfrozen inside a frozen ABI dependency that reaches the component
candidate (`prepare.ts` `freezePreparedIrValue(input)`). A syntactic scan (`Object.freeze` of an object literal, or of
a local initialised with one, holding an unfrozen object or array literal; `src/ir/**`, `src/backend/wasmgc/{program,
resources}`, `src/compiler`, `src/test262`, 502 files) found 29 sites; the rest do not reach `freezePreparedIrValue`
or a settled verdict:

- `src/ir/string-method-surface.ts` (method rows) and `src/ir/program/builtin-prototype-keys.ts` (`conversions`):
  module constant tables, read for lookups only.
- `src/backend/wasmgc/program/native-string-values.ts:553` (`strings`): a dependency record holding live reservation
  objects, compared by identity in `native-values.ts`, never frozen as data.
- `src/backend/wasmgc/resources/native-invocation.ts:197` (`types: []`) and its non-empty sibling (frozen `types` of
  unfrozen rows): the file imports only `preparedIrDataMismatch`, and the layout is compared against a fresh one, so
  no identity shortcut applies.

The scan sees literals only; a producer that freezes a parent over a child it got from elsewhere is not found by it.
The instrumented N=60 run (below) is the evidence for that class on the measured path.

**Trusted, stated** (validation off): for a frozen data-shaped root, a nested function, accessor or cycle is no longer
refused and `preparedIrDataMismatch(x, x)` no longer walks. A Proxy over a frozen record, and a frozen array with holes
or extra named properties, also pass by reference; no in-tree producer makes either. That is the trust #7380 grants
the compiler's own data; validation on re-proves it. Evidence that no producer on the measured path breaks the
bottom-up rule: an instrumented N=60 run compared the table's answer with the shape answer at every query; every
query where only the shape said "deeply frozen" was confirmed deep by a full walk at the copy, compare and
settled-verdict sites (1.2 M + 0.17 M + 1.0 M queries, 0 shallow); the only shallow roots were the two inside
`freezePreparedIrRuntimeValue`'s own walk, which it still descends into.

**With the self-checks on** (`JS2WASM_VALIDATE_PREPARED=1`, tests and CI) `isDeeplyFrozenPreparedIrValue` answers
false for every value: no root is taken on trust, `immutableCopy` copies, `preparedIrDataMismatch` walks, the settled
verdicts' `isImmutable` walks its whole input, and the census compares every slot (the dense role index only narrows
the slots before the same `preparedIrDataMismatch` filter, so it selects the same rows in the same order; the census
tests pass). Without that switch, the structural answer failed 15 tests that alter compiler data under a frozen wrapper
after authentication (`isImmutablePreparedIrValue` exactness and the currentness rechecks in
`issue-7354-perf-string-authentication`, `issue-7354-perf2-settled-checks`, `issue-3518-native-object-get-owner`, and
the forged `units` map). Cost of the exact walks: the validated `check:prepared-bytes` run took 149 s wall / 109 s user
against 124 s / 94 s on base (one run each, box load 12).

**Removed with #7380 5b** (lead decision, review round 1): the validation-only branch in
`isDeeplyFrozenPreparedIrValue` and the 15 forged-data test cases above leave together with the settled verdicts. Until
then, in production the settle decisions at `native-string-output-requirements.ts` (`settledAtIssue` at issue,
`checkUnlessSettled` at use) and `native-value-resources.ts` (same pair) are unconditional: their inputs are frozen
roots (`Object.freeze([...])` of prepared data), so they settle at issue.

**Tests**: none leave. New: `tests/issue-7704-deeply-frozen-prepared-data.test.ts` (validation off inside the test,
restored in `afterEach`): a produced copy is returned by identity; a `preparedIrReadonlyMap` of a live member is not
trusted and is copied; a frozen array under an unfrozen root is trusted (shared) while an unfrozen one is copied
deeply; `freezePreparedIrRuntimeValue` freezes the children of a frozen top object and settles its map; with
validation on nothing is trusted and the copy is equal.

**Code-quality acceptance**: no new module, no new collection; one shape rule, one collection brand rule.

## Result (2026-12-03, base `4a72c98d`)

`src/ir/program/data.ts` +17/−22; no other src file. Acorn probe (`.tmp/acorn-ir.mts`, validation off; the box was
shared, load 9–16, so wall times are noisy):

| N | base | head | sha1 (both) |
| ---: | ---: | ---: | --- |
| 200 | 139.7 s wall, 122 s user, peak 2.39 GB | 174.3 s wall (load 13), 117 s user, peak 2.38 GB | `5f63db74cb0f` |
| 300 | 371–428 s (#7695 lane, 2026-12-02); this lane's base run was OOM-killed | 251.7 s wall, 225 s user, peak 4.33 GB | `247196953771` |

- `check:prepared-bytes` (804 rows): identical to base, with validation off and with it on.
- Tests (validation on, batches of ≤4 files): every file importing `data.ts`, the settled verdicts or the census
  passes, except failures that are identical on base (`issue-3518-native-number-format-resources` 3,
  `issue-3518-program-codec-replay` 5, `issue-3518-checked-delay-combinator-reservations` 4,
  `issue-3518-typed-program-source-free` 4). `issue-6915-linear-owned-ascii-append-copy-kernel` stops at a missing
  evidence environment variable (`JS2WASM_APPEND_EXPECTED_PROVENANCE`); not run on base.
- No table remains: `deeplyFrozen` is gone, and `nativeCollectionBrand.cache` is written only by the validation-only
  probe.

## Review round 1 (2026-12-03): fixes, measured at the merged base `origin/main` + this branch

Findings F1–F8 of the review are addressed above (collection bit: F1/F2; producers and scan: F3; trust stated: F4,
F8; new test, switch header, census: F5; stale comments in `settled-verdict.ts` and the census: F6; one shape rule:
F7). Base = this branch's changed `src/` files replaced by `origin/main`'s (file-copy A/B).

- `isDeeplyFrozenPreparedIrValue` on a 200k-entry settled `FrozenMap`, 200 queries: 0.07 ms (reviewer's probe on the
  previous commit: 11.3 s).
- `check:prepared-bytes` (804 rows): identical to base with validation off and with it on.
- Acorn N=200, validation off: sha1 `5f63db74cb0f` on base and head. Base 110.6 s, peak 2.45 GB; head 94.6 s / 98.4 s,
  peak 2.85 GB / 2.58 GB (two runs, load 4–6; the peak RSS spread between runs is as large as the difference).
- Tests (validation on, batches of ≤4): the 21 files plus the new one pass, except the failures identical on base
  listed under Result.

## Acceptance

- No weak or strong collection holds one entry per frozen prepared object on the production path (validation off).
- `npm run -s check:prepared-bytes` output identical to base (file-copy A/B in this worktree).
- Acorn prefix binary sha1 identical: N=200 `5f63db74cb0f`, N=300 `247196953771`.
- Typecheck, the ratchet gates, and the tests that import `data.ts`' freezers, run with validation on.
