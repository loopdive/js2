---
id: 7695
title: "Prepared path: whole-program compile time is super-linear (acorn: 6 min for 300 statements)"
status: in-progress
created: 2026-12-02
updated: 2026-12-02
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
- Performance: `planNativeInvocationRequirements` grows linearly from N=60 to N=300 (e ≤ 1.2) and is under 10 s at
  N=300 (76.9 s today).
- Code quality: no `demands.owners.find` left under `src/ir/program/` and `src/backend/wasmgc/`; one index, one
  memo mechanism (the existing one); no parameter that only forwards an occurrence list; no touched file or
  function grows past its budget without a split.

## Result

(filled in by the PR)
