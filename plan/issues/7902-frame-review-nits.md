---
id: 7902
title: "Frame planner and binder: three non-blocking review nits from #7886"
status: backlog
sprint: Backlog
created: 2026-12-07
updated: 2026-12-07
priority: low
feasibility: easy
reasoning_effort: low
task_type: refactor
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
# #7886 introduces the code these nits touch; it is not listed in depends_on until its issue file is on main.
related: [7886]
---

# Frame planner and binder: three non-blocking review nits from #7886

The third adversarial review of #7886 (head `42f93c3a`, 2026-12-07) raised two blocking findings, fixed in #7886
(`880abe42`), and three nits. The lead ruled the same day that, after that round, non-blocking findings go to a
follow-up instead of growing the PR. This issue holds them.

## Scope

1. **A leftover hand-written operation type.** `src/ir/program/prepared-async-frame-operations.ts:47`,
   `FrameOperations.convert`, declares `let operation: FrameNumericConversion | B`. Use
   `FrameConversionRow<B>["operation"]` from the contracts, as the class's `conversions` field does.
2. **One frame module keeps its own `ext`.** `src/backend/wasmgc/async/prepared-async-frame-adapter.ts:32` declares
   `const ext: ValType = { kind: "externref" }`. Import the one `ext` that `src/shared/contracts/frame-auxiliaries.ts`
   exports, as every other frame module does since #7886.
3. **`isKept` uses a runtime lookup for a compile-time guarantee.** `src/backend/wasmgc/resources/prepared-frame-operations.ts:21,48-49`
   builds `BRIDGE_KINDS` and calls `Object.hasOwn` only so that a new `FrameBridge` kind is a compile error. Compare
   against the derived `FrameKeptOperation["kind"]` instead, so the check stays a plain comparison. The reviewer rated
   this optional; keep the lookup if the plain form loses the guarantee.

4. **`sharedFrameRows` takes five arguments** (`src/ir/program/prepared-frame-planning.ts`, approval review of
   `880abe42`). All five are locals of `planFrame`, and two type parameters (`F`, `A`) exist only to carry
   `machinery`'s types. Pass `machinery` and `layout` whole.
5. **`ResolverRows`'s `?: never` admits an explicit `undefined`.** A resolver row written `owner: undefined` compiles.
   It is harmless, because the shared rows win the spread. Tighten the type if a cheap form exists (same review).

## Acceptance

- All five applied, or items 3 and 5 rebutted in the PR.
- Output byte-identical: the 16 frame pins (`issue-7872-prepared-frame-emission`, `issue-7873-*-pins`,
  `issue-7886-prepared-frame-pins`) and `check:prepared-bytes` unchanged; gc output unchanged.
- No net `src` growth.

## Implementation Plan

Three local edits in the files above; no new module, no new export. Verify with the pin tests and
`scripts/prepared-byte-identity.mts`.
