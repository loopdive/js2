---
id: 8041
title: "Prepared path: built-ins the realm's caller cannot call — Object.is"
status: done
assignee: ttraenkler/claude-ir-realm-builtin-calls
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7914
related: [7914, 8037, 7770, 7934, 8005]
loc-budget-allow:
  # 2026-12-16 (#8041): +1 line, the `"is"` row of NATIVE_OBJECT_STATICS beside its siblings (one name per line is
  # the list's formatted shape; the list is the catalog's one answer to "is this Object static native").
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8041 — built-ins the realm's caller cannot call: Object.is

This lane continues #7914 (`plan/issues/7914-realm-builtin-method-algorithms.md`, old lane T-main-red, no open PR).
#7914's slices stay its own; this issue takes the largest callees of the bucket as measured on main `a68dffe5`.
**2026-12-16:** the concat half (IsConcatSpreadable) landed first as #8037
(`plan/issues/8037-prepared-concat-is-concat-spreadable.md`, PR 8143); this lane merged main, took #8037's concat
algorithm unchanged and dropped its own, so what remains here is `Object.is`.

## Problem (measured)

Run-time abort "call through a value of a built-in the realm cannot call" (`__realm_builtin_caller`): 87 of the 1,200
ES2015 sample files (`/home/user/lanes/s15.jsonl`) and 11 of the 1,200 ES5 ones (`/home/user/lanes/s5.jsonl`), census
on main `68cde243`. The name is misleading: a direct call `Object.is(a, b)` or `[].concat(x)` reaches the same abort
when the realm holds the built-in but no rung (an identity test with an algorithm, `heldBuiltinRungs`) answers it.

**Which built-in.** A local probe (never committed) on `a68dffe5` ended the caller's ladder with one identity test per
`NATIVE_VALUE_INTRINSICS` id, each aborting with its id, and made `js.object.intrinsic` answer `null` for an id the
realm does not hold. A 378-rung chain overflows the lowering's stack in most files, so it named the callee of 16 of the
98 files; each named callee was the method of the file's own directory. By directory, the 98 files are:

| callee (directory) | files | | callee (directory) | files |
|---|---|---|---|---|
| Array.prototype.concat | 15 | | Map.prototype.* | 8 |
| Object.assign | 6 | | Date.prototype getters/setters (+ annexB setYear) | 8 |
| Object.is | 5 | | RegExp.prototype flag getters | 6 |
| Array.prototype slice/splice/map/flat/flatMap | 10 | | annexB String HTML methods | 5 |
| %ArrayIteratorPrototype%.next (`values`) | 4 | | 31 others | ≤ 2 each |

**Why concat aborted** (fixed by #8037). `arrayConcat` (#7770) had no IsConcatSpreadable (§23.1.3.2.1): it spread by IsArray alone. So
in a program that names `Symbol` the rung was dropped (`dynamic-prototype-methods.ts`) and the value read withheld
(`source-plain-objects.ts`), and every concat call there reached the caller's abort.

**Why Object.is aborts.** `%Object.is%` is in `NATIVE_VALUE_INTRINSICS`, so `realmHoldsStatic("Object.is")` turns off
the static-predicate lowering on the Prepared path, but `is` is not a native Object static: no rung answers it.

## Implementation Plan

1. **Concat:** taken from #8037 on main (no change here).
2. **`Object.is` a native Object static**: `"is"` joins `NATIVE_OBJECT_STATICS` (`native-realm-catalog.ts`), and
   `objectStatic` (`dynamic-object-statics.ts`) gains its arm beside its siblings: SameValue by the realm's existing
   `js.object.same-value`, boxed. Both the direct call (`realm-static-call.ts`) and the call through a value
   (`objectStaticTest`) take that one arm.
3. No new module, no new runtime body, no new host import.

Reuse: `js.object.same-value`, the native-static table and its `objectStatic` switch.

Acceptance:

- Correctness: `tests/issue-8041-prepared-realm-builtin-calls.test.ts` agrees with node (Object.is of NaN, ±0 and a
  run-time -0, objects, symbols, missing arguments, through a value, `.call`, `.apply`, `.bind`, its `length`).
- No pass → not-pass on the measured subset or on the ES5 sample.
- Code quality: Object.is is one row and one arm of the existing static table; no function or file over its budget.

## Result

Census `scripts/ir-census/prepared-census.mts --harness real --jobs 3 --timeout-s 240`, 2026-12-16, after merging
main `0af7bfaa` (which carries #8037's concat). Base = main `0af7bfaa` (`/home/user/wt-base`), branch = this change.

| Set | Files | Base | Branch | Lost |
| --- | --- | --- | --- | --- |
| every ES5 + ES2015 file under `built-ins/Object/is/` | 21 | 4 | 21 | 0 |
| regression set: other ES5/ES2015 files naming `concat` or `Object.is`, every 60th file under `built-ins/Object/` | 65 | 55 | 55 | 0 |
| ES5 guard: the 1,200-file ES5 sample (`/home/user/lanes/s5.txt`) against `s5-main.fixed.jsonl` (main `a68dffe5`) | 1,200 | 978 | 987 | 0 |

The guard's one "child exited" row (`annexB/language/global-code/if-decl-else-decl-a-global-skip-early-err.js`)
passes when run alone; its 10 gains are main's (eval completion and global code), not this change's.

Not done here (next slices, by the bucket table above): Object.assign (6 sample rows), the Array copy family
(slice/splice/map/flat/flatMap species, 10), Map.prototype iterators and getters (8), Date getters (8), RegExp flag
getters (6).

Adversarial review (fresh context): READY with minor findings, all fixed: the `is` arm now boxes through the shared
`boxedBoolean` (as does the `isExtensible`/`isFrozen`/`isSealed` arm, emitted bytes unchanged: sha256 of a probe
compile identical before and after), the spec citation is §20.1.2.14, and the test covers symbols, `.apply`, a
run-time -0 and `.bind`.

Tests: `tests/issue-8041-prepared-realm-builtin-calls.test.ts` (node agreement) and
`tests/issue-3518-native-realm-requirements.test.ts` (catalog list gains `%Object.is%`) green.
`tests/issue-2375-object-is-native.test.ts` "a mixed (any) receiver still routes to the host __object_is path" fails on
base `a68dffe5` too (checked with this change's catalog line reverted).
gc output: every change is on the Prepared path (the dynamic-value legalization, `tryLowerRealmStaticCall` behind
`createsFunctionObjects`, the native realm's catalog); `byte-diff-corpus` was not run.
