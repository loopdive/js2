---
id: 8539
title: "Prepared path: value types, object-access pack and allocation registry once per immutable input"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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

Measured 2026-12-22 on main `6609241946` with PRs 8484, 8478 and 8518 merged (main alone refuses the file), one
`--cpu-prof` run, self-checks off, `temporalHelpers.js` with `assert.js` and `sta.js` (73.6 s of profile):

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

**Trade-offs.**

- Where the host's `Array.prototype` or `Object.prototype` is patched, nothing settles, and the three requirement passes
  walk a body per use instead of once per pass. The result is the same, the compile is slower. Every settled check has
  this limit already.
- A settled lookup compares the two shared prototypes (about 7 µs), so the two ABI modules, which ask per call site, look
  the types up once per function.

No check is dropped. A pack is still authenticated as issued, and a copy is still refused.

### Acceptance criteria

- Module bytes are equal on the proving programs, with and without `JS2WASM_VALIDATE_PREPARED`.
- The registry is restored as often for six accessors as for one.
- A function that can still change is walked at every use.
- Code quality: `nativeAsyncCallableValueTypes` has one caller under `src/ir/program/` and `src/backend/`, and no pass
  walks a body for a result another pass already has.

## Result

2026-12-22, main `6609241946` against this branch, CPU seconds of a compile, fresh processes in turn, 5 runs each, load
about 4 on 4 cores, self-checks off, module bytes equal in every row. The last two rows ran on a throwaway merge of main
with PRs 8484, 8478 and 8518.

| Program | Best before | Best after | Median before | Median after |
| --- | --: | --: | --: | --: |
| short test262 file with `assert.js`, `sta.js` | 4.1 | 3.9 | 4.5 | 4.3 |
| the same with `propertyHelper.js` | 9.7 | 10.2 | 11.0 | 11.1 |
| the first 950 lines of Acorn | 15.8 | 15.4 | 16.2 | 15.6 |
| `TypedArray/prototype/reverse/name.js` | 33.6 | 31.8 | 35.3 | 32.2 |
| the Temporal library with PlainTime | 14.3 | 14.3 | 15.4 | 15.3 |
| `temporalHelpers.js` with `assert.js`, `sta.js` | 89.4 | 67.7 | 91.5 | 68.1 |

Programs of up to 100,000 IR instructions show no difference beyond the noise. The timed build differed from the final
code in one point: the two ABI modules now look the types up per function instead of per use. The repeat with the final
code, same day, 5 runs, all rows on the throwaway merge, bytes equal:

| Program | Best | Median | Peak memory |
| --- | --: | --: | --: |
| short test262 file with `propertyHelper.js` | 8.1 → 7.7 | 8.7 → 8.6 | 525 → 519 MB |
| `TypedArray/prototype/reverse/name.js` | 26.3 → 25.3 | 28.2 → 25.9 | 1,234 → 1,162 MB |
| the Temporal library with PlainTime | 12.0 → 11.8 | 13.8 → 13.2 | 560 → 549 MB |
| `temporalHelpers.js` with `assert.js`, `sta.js` | 72.1 → 50.6 | 74.3 → 59.1 | 2,478 → 2,152 MB |

Bytes: the 805 proving programs of `scripts/prepared-byte-identity.mts` (748 modules, 29 refusals, 28 errors) are equal,
with `JS2WASM_VALIDATE_PREPARED` on and off.

**Tests changed.** Three tests of issue 3518 derived a second access pack for the same program and expected a refusal. A
program now has one pack, so they take the pack of an equal program instead (encoded and decoded), which is still
refused. In `issue-3518-native-object-get-owner` the refusal comes from an earlier check with another text.
