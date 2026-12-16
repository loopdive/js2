---
id: 7695
title: "Prepared path: whole-program compile time is super-linear (acorn: 6 min for 300 statements)"
status: done
completed: 2026-12-03
created: 2026-12-02
updated: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
task_type: performance
area: ir, backend
goal: ir-full-coverage
related: [7684, 7380, 7354]
---

# Prepared whole-program compile time is super-linear

## Problem (measured)

Run 2026-12-02 on `origin/main` `d93a7ae7`, 4-core container, Node 22.23.5. Input: acorn 8.16.0
(`tests/dogfood/setup-acorn.mjs`) in script form (the `export {…}` line removed), cut after N top-level statements.
Nine top-level regular expressions are replaced by a stub object and the two `X || (function …)` initialisers
(`hasOwn`, `isArray`) by function declarations, because top-level code that refuses stops the compile. Entry:
`compile()` of `src/test262/test262-prepared-entry.ts`, `target: "standalone"`, `allowJs`, abort bodies on (the
default), `JS2WASM_VALIDATE_PREPARED` unset. Probe: `.tmp/acorn-ir.mts` (scratch, not committed).

| N statements | wall (3 runs in parallel) | peak RSS | abort bodies | binary |
| ---: | ---: | ---: | ---: | ---: |
| 60 | 40 s | 1.4 GB | 7 | 399,945 B |
| 120 | 56 s | 1.9 GB | 21 | 600,772 B |
| 200 | 141 s | 2.6 GB | 24 | 1,031,803 B |
| 300 | 371 s (428 s alone, with counters) | 3.9 GB | 35 | 1,610,864 B |

`node --cpu-prof`, inclusive seconds per frame, and the growth exponent `e` between N=60 and N=300
(`e = log(t300/t60) / log(5)`; 1 is linear, 2 is quadratic). CPU totals: 44 / 60 / 145 / 376 s.

| # | frame | 60 | 120 | 200 | 300 | share at 300 | e |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | `emitPreparedNativeStringLiteral` → `completedOwner` (`src/backend/wasmgc/program/native-string-values.ts`) | 4.7 | 8.9 | 21.8 | 84.6 | 22 % | 1.8 |
| 2 | `planNativeInvocationRequirements` (`src/ir/program/native-invocation-requirements.ts`) | 2.6 | 7.6 | 31.3 | 76.9 | 20 % | 2.1 |
| 2a | of it: `calculate` of `native-object-result-requirements.ts`, run twice (derive, then `assert…Current`) | 1.6 | 5.3 | 24.4 | 60.3 | 16 % | 2.3 |
| 3 | `runtimeCensus` → `nativeSlots` → `isFormatterScratch` → `numberFormatRadixSupportDeclarations` | 0.2 | 0.2 | 0.5 | 21.5 | 6 % | 3.0 |
| 4 | `immutableCopy` self time (`src/ir/program/data.ts`) | 3.2 | 1.9 | 2.8 | 66.7 | 18 % | cliff |
| 5 | garbage collector | 7.6 | 10.2 | 30.0 | 84.8 | 23 % | 1.5 |

(Rows overlap: row 4 is self time inside rows 1 and 3.)

What each one is:

1. Every string literal emitted re-authenticates the whole string pack: `completedOwner` → `ownerFor` re-checks the
   reservation input, re-declares the string-output recipe, deep-freezes it and compares. Cost per literal grows
   with the pack, so the total is literals × pack. This is class M3 of
   [#7380](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7380-prepared-validator-instead-of-self-authentication)
   (step 5b, not done yet). Experiment: returning the filled owner at once gives the same binary
   (sha1 `247196953771` at N=300) and 283 s instead of about 371 s.
2. A real quadratic scan, independent of any check. `calculate` in `native-object-result-requirements.ts` loops
   over every owner and, per owner and view, over **every** occurrence of the program; each matching row calls
   `nativeValueBufferSelected`, which finds the owner with `demands.owners.find`; `indexNativeValueDefinitions`
   scans all occurrences again per owner and view (28 s). `assertNativeObjectResultRequirementsCurrent` then
   repeats the whole computation (33 s of the 60).
3. The provider census rebuilds and freezes the number-format declarations once per native slot.
4. A cliff, not a slope. `deeplyFrozen` in `data.ts` is one `WeakSet` holding every frozen prepared object:
   3.8 million adds and 25 million `has` at N=300, at least 1.9 million entries still alive at the end. V8 gives an
   object a 21-bit identity hash, so a weak table past about 2 million keys collides heavily. Micro-benchmark on
   this box (`has` + `add` of a fresh object): 0.9 µs at 1 million entries, 5.1 µs at 2 million, 28 µs at
   4 million. This is why 300 → 420 statements does not finish in 20 minutes.
5. Follows from the allocation of 1 to 4.

One PR per independent term. **This issue is term 2**, the only one that is a plain algorithm fix. Terms 1, 3 and 4
get their own issues (ids requested from the lead).

## Implementation Plan

Term 2: look up an owner, and an owner's occurrences, through one index built once per demand census.

### Target structure

- **Module:** `src/ir/program/native-string-value-demands.ts`, next to `collectNativeStringValueDemands`. It owns
  the census (`NativeStringValueDemands`), so the derived lookup of that census belongs there. No new file.
- **New export:** `indexNativeStringValueOwners(demands)` returning a frozen
  `{ owners: ReadonlyMap<IrUnitId, owner row>, occurrences: ReadonlyMap<IrUnitId, readonly number[]> }`:
  the owner row by unit id (the first row wins, as `Array.prototype.find` did) and each owner's occurrence indices
  in ascending order (both views; callers keep filtering by view).
- **Reuse:** the existing `settledChecks` of `src/ir/program/settled-verdict.ts`, exactly as the `inventories`
  table in the same file does: the index is a pure function of the census, kept while the census cannot change,
  rebuilt at every call for a census that can (a hand-built one in a test). No new memo mechanism, no
  `WeakMap` of its own.
- **Duplicates removed:**
  - every `demands.owners.find((row) => row.unitId === …)` under `src/ir/program/` and `src/backend/wasmgc/`
    (15 sites) reads `owners.get(…)` of the index;
  - the local `byOwner` table in `calculate` of `native-object-access-requirements.ts` goes; with it the
    `occurrences` parameter of `indexNativeValueDefinitions` and of the helpers that only forward it
    (`definitionsFor`, `operationRows`, `pairOwnerOperations`, …), which then read the index;
  - `nativeValueBufferSelected` takes the index instead of the census and does no search;
  - the per-owner loops over `demands.occurrences` that skip rows of other owners (`calculate` and
    `proveObjectGetterReturns` in the object-result files, `indexNativeValueDefinitions`) iterate the owner's
    occurrence list.
- **Hoisting rule:** `indexNativeStringValueOwners(demands)` is called once per function, never inside a loop over
  occurrences (each call costs a settled-verdict check).

### Order of results must not change

Every converted loop visited occurrences in ascending index and filtered by owner; the owner list is the same
subsequence, so `uses`, `gaps`, definitions and thrown messages come out in the same order. A census whose buffer
names an owner absent from `owners` still fails with the message it has today (`missing buffer owner`, or the
caller's own text).

### Steps

1. Add the index and convert `native-value-definitions.ts`, `native-object-result-requirements.ts`,
   `native-object-result-values.ts`, `native-object-access-requirements.ts`, `native-prototype-requirements.ts`.
2. Convert the remaining `owners.find` sites.
3. Measure N=60/120/200/300 before and after on the same box, one run at a time, and profile N=300. If
   `objectResultDefinitions` (one definition table rebuilt per use) is still over 5 % of the compile, keep the
   table per owner and view in the index in the same PR; otherwise leave it.

### Acceptance

- Correctness: `npm run -s check:prepared-bytes` output identical to base; `scripts/byte-diff-corpus.mts
  --corpus sample` and `--corpus prepared` report no difference; the acorn prefixes give the same sha1 as base
  (N=300: `247196953771`); the existing tests of the touched modules pass with `JS2WASM_VALIDATE_PREPARED=1`.
- Performance: the term-2 scan is removed (105 → 4.5 s); the remaining 23.6 s in settled-verdict / isDeeplyFrozen
  is term 4, owned by
  [#7704](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7704-prepared-deeply-frozen-weak-table) (PR #7777).
  The whole-function targets (`planNativeInvocationRequirements` linear from N=60 to N=300, e ≤ 1.2, and under 10 s
  at N=300) move to #7704.
- Code quality: no `demands.owners.find` left under `src/ir/program/` and `src/backend/wasmgc/`; one index, one
  memo mechanism (the existing one); no parameter that only forwards an occurrence list; no touched file or
  function grows past its budget without a split.

## Result

Measured 2026-12-03 on a 4-core container, Node 22.23.5. Base: `origin/main` `af945049`. Head: `989986d8` (the
index, `04e4a592`, merged with `af945049`, plus the review fixes). One compile at a time, nothing else running, each
under `node --cpu-prof`, one run per point.

### Probe

Not the probe of the Problem section (its stub object and declaration rewrites were not committed, so its sha1
`247196953771` cannot be reproduced). Used instead: `.tmp/acorn-n-7695.mjs` (scratch), which takes the committed
`acorn-prepared-walls.mjs` route: `pinnedAcorn().script`, the peels `regexp-literal,new-regexp,or-function,symbol-guard`,
`leadingStatements(N)`, `compile()` of `src/test262/test262-prepared-entry.ts` with `PREPARED_OPTIONS`. The numbers
are therefore not comparable with the Problem table, only base against head.

### Compile time

`plan` is `planNativeInvocationRequirements` inclusive CPU seconds; `plan w/o settle` subtracts the frames under it in
`settled-verdict.ts` (the `isImmutable` walk, whose `deeplyFrozen.has` is term 4).

| N | wall base | wall head | plan base | plan head | plan w/o settle base | plan w/o settle head | `objectResultDefinitions` base / head | binary (both) | sha1 (both) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 60 | 37.4 s | 36.5 s | 3.0 | 1.1 | 2.7 | 0.6 | 0.7 / 0.1 | 465,894 B | `41b5239aa39e` |
| 120 | 78.4 s | 63.4 s | 13.2 | 2.4 | 12.3 | 1.2 | 4.3 / 0.1 | 841,510 B | `6d04b54d534b` |
| 200 | 167.2 s | 112.2 s | 44.6 | 4.5 | 43.1 | 2.7 | 15.3 / 0.2 | 1,353,721 B | `ab5900451b24` |
| 300 | 609.2 s | 416.0 s | 109.6 | 28.1 | 105.3 | 4.5 | 37.8 / 0.3 | 2,026,170 B | `359b4f7866e2` |

Growth exponent of `plan`, N=60 → 300: base 2.24, head 2.01; without the settled-verdict frames: base 2.28, head
1.25. N=60 → 200: head 1.17 (1.25 without them). Peak RSS at N=300: 5.4 GB base, 4.2 GB head.

**The performance acceptance is not met.** At N=300 `planNativeInvocationRequirements` takes 28.1 s (criterion:
< 10 s) and grows with e = 2.0 (criterion: ≤ 1.2). The scan this issue removes is gone: the frames of the requirement
passes themselves fall from 105 s to 4.5 s, and `calculate` of `native-object-result-requirements.ts` no longer
appears. What remains is 23.6 s of settled-verdict checks (18.6 s of it `isDeeplyFrozenPreparedIrValue`), the
WeakSet cliff of term 4. Part of it is new: the first `indexNativeStringValueOwners` call per census settles its
holder by walking the census with `isImmutable`, a walk that `settledAtIssue(pack)` of the object-access pack also
does. Under `deriveNativeObjectAccessRequirements` the settled-verdict frames grow from 36.4 s (base) to 47.9 s
(head) at N=300, while its `calculate` falls from 18.4 s to 2.8 s. Below N=200 that walk costs under 1 s; it is the
cliff, not the walk, that makes it expensive. Without the term-4 fix, the 10 s target cannot be met at N=300 with
this mechanism. Without the settled-verdict frames, the remaining exponent is 1.25, still slightly above 1.2.

Plan step 3: `objectResultDefinitions` is 0.3 s of 420 s CPU at N=300 on head (0.07 %, threshold 5 %), so the
definition tables stay per use (review finding SF4: not done, by this number).

### Correctness

- `npm run -s check:prepared-bytes`: 804 lines, identical base vs head (exit 0 both).
- `scripts/byte-diff-corpus.mts --corpus sample` (`INPUT_ROOT=/home/user/js2`): IDENTICAL, 2226 identical binaries,
  0 differ, 0 crash rows, 0 order-dependent rows.
- `--corpus prepared` (995 compiles, standalone): IDENTICAL, 300 identical binaries, 695 fail on both, 0 differ.
- acorn prefixes: the same sha1 base vs head at N=60, 120, 200 and 300 (table above).
- Tests of the touched modules (42 files importing a changed module or a helper that does), with
  `JS2WASM_VALIDATE_PREPARED=1`, plus `tests/dogfood/acorn-prepared.test.ts`: 1689 pass, 123 fail in 18 files
  on head, and the same 123 (same names) fail on base `af945049`. They fail without the variable too (for example
  "WasmGcEmitter: string.const runtime is unavailable", "return[0] type externref not assignable to declared result
  i32"), so they predate this change; the acceptance item "the existing tests pass" is not met on base either.
  `tests/issue-7139-native-async-value-scopes.test.ts` (the test this change edits) and `acorn-prepared.test.ts`
  pass.
- Gates on head: `check-loc-budget` and `check-func-budget` (both against the merge base and `LOC_GATE_BASE=af945049`),
  `check-coercion-sites`, `check:oracle-ratchet`, `check:dead-exports`, `check-compiler-boundaries --mode inventory`,
  `typecheck`: all pass. `grep -rn "owners.find" src/ir/program src/backend/wasmgc`: empty.

### Review fixes (`989986d8`)

- `needsObjectResultProof` read every occurrence per owner; it now reads the owner's occurrence list.
- The index leaves out a row with no buffer or no owner row, so callers still fail with their own messages instead of
  a TypeError from the index build. The per-owner lists are frozen.
- `booleanGetterUse` (`native-getter-invocation-requirements.ts`) replaces two copies of the Boolean-getter search
  (`native-primitive-boundary-abi.ts`, `resources/native-invocation.ts`).
- The index is named `index` at every call site.

## Follow-up

Scans of the same owners × rows shape outside this plan's scope (not measured as hot at N=300):

- `src/ir/program/native-prototype-requirements.ts:137`: `access.uses` filtered per owner.
- `src/ir/program/native-object-result-requirements.ts:118` and `:163`: `access.uses` scanned per selected Get.
- `src/ir/program/native-invocation-requirements.ts:173`: `source.allocations` filtered per allocation.
- `src/backend/wasmgc/program/native-invocation-abi.ts:160` and `native-string-output-abi.ts:168`:
  `prepared.functions.find` per owner.
- `src/ir/program-native-async-resources.ts:160` still has `demands.owners.find` (outside the two directories the
  acceptance grep covers).
- The isImmutable walk of a census (above) belongs with term 4: either the census is registered as deeply frozen when
  it is built, or the WeakSet cliff is removed.
