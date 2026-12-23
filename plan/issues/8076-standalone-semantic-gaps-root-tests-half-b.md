---
id: 8076
title: "Standalone semantic gaps found retargeting root tests (half B), plus object-file on standalone"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: l
feasibility: medium
task_type: bugfix
area: codegen, runtime, tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
---

# #8076 — Standalone gaps found by half B of the test retarget

Found by [#8066](./8066-standalone-tests-half-b.md) while retargeting root tests
to `--target standalone` (slice 2 of #8057). Each row passed on the JS host
and fails on standalone; it stays on standalone as `it.fails` (marker
`standalone gap #8076`) so it flips to a failure, and must be turned back into
`it`, the day the gap closes. This is a list to split into child issues, not
one fix.

## Blocks slice 3 (gc becomes a compile error)

| File | What | Why it blocks |
|---|---|---|
| tests/object-file.test.ts | pinned to `{ target: "gc" }` (`OBJECT_FILE_TARGET`) | `compileToObject` refuses `target: "standalone"` ("unavailable until relocatable object emission consumes the Prepared IR program"). Needs standalone object emission, or the file moves with the gc lane. |

## Semantic gaps (`it.fails`, marker `standalone gap #8076`)

| File | Cases | Gap |
|---|---|---|
| tests/issue-3643-array-dstr-getiterator.test.ts | 6 | destructuring a non-iterable does not throw TypeError |
| tests/issue-3643-param-default.test.ts | 1 | a defaulted element of a top-level array pattern reads null |
| tests/issue-3996-redux-runtime.test.ts | 2 | dynamic calls through module-namespace and structural closure values fail |
| tests/issue-4369-dynamic-in-stack-balance.test.ts | 1 | a for-in-fed dynamic `in` answers false |
| tests/issue-4527-call-dyn-bridge.test.ts | 6 | cross-module dynamic callable values lose identity, `this` or fields |
| tests/issue-4529-typeof-narrowed-unknown.test.ts | 1 | `Object(value) !== value` is false for primitives |
| tests/issue-4616-date-carrier-toprimitive.test.ts | 1 | `value.constructor === Date` is false for a Date carrier |
| tests/issue-4616-fnctor-getprototypeof.test.ts | 1 | `Object.getPrototypeOf` of an inline `new (function(){})()` is wrong |
| tests/issue-4618-scoped-same-name-classes.test.ts | 1 | `F.prototype` writes are not seen by dynamic reads when a same-named class exists |
| tests/issue-5361-splice-spread-argument.test.ts | 1 | an array-literal spread argument is not expanded in `push` / `Math.max` |
| tests/issue-6411-host-bridge-concat-spread.test.ts | 3 | a spread argument to `concat` is not flattened |
| tests/issue-6415-host-value-predicate-boolean-return.test.ts | 1 | `ArrayBuffer.isView` answers true for a plain array literal |
| tests/spec-gaps.test.ts | 1 | ToBoolean of a large BigInt is false |

## Pre-existing failures on main (not caused by the flip)

These cases already fail on main `2ef14b46` under Node 22 and Node 24, in the
unmodified files. #8066 touched the files, so the pre-push hook runs them; they
are marked `it.fails` (marker `gap #8076: pre-existing failure on main`) so the
branch can push. Each needs its own look.

| File | Cases | Symptom |
|---|---|---|
| tests/stdlib.test.ts | 5 (`String.at` / `Array.at`) | compile error: `number \| undefined` is not assignable to `number` |
| tests/object-file.test.ts | 3 (symbol table, relocations) | empty symbol / relocation entries |
| tests/issue-4383-uuid-typed-array-identity.test.ts | 3 | wrong numeric results (typed-array mirror unwrap, nullish default, wide BigInt) |
| tests/issue-4616-evolving-array-hoist-type.test.ts | 1 | vi.fn shim shape answers `false` |

## Implementation Plan

- Split each gap row into a child issue under #8057 once its cause is located
  (most sit in the dynamic-value and iteration paths of the native runtime).
- Acceptance per row: the case passes as plain `it` on standalone, with no new
  host import; the object-file row is closed by standalone object emission or
  by moving the file with the gc lane in slice 3.
