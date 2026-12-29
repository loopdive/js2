---
id: 10428
title: "Enforce passing regressions still marked as expected failures in the root suite"
status: in-review
sprint: current
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: test
area: testing
goal: ci-hardening
parent: 10339
related: [10427, 10340, 3340, 6783]
assignee: "ttraenkler/codex"
---

# Enforce passing regressions still marked as expected failures in the root suite

## Evidence

Among the 5,099 files that [the main run](https://github.com/loopdive/js2/actions/runs/52385377036/job/162198049636)
finished at `2af4f9138acf`, 14 reported 25 tests that passed despite an `it.fails` marker. The baseline
writer refuses to bank such a run even when every file reports. Other tests may surface when the
remaining 1,123 files run.

## Implementation Plan

Use the assertion names in the [original partials](https://github.com/loopdive/js2/actions/runs/52385377036/artifacts/18106709228).
Keep the same inputs and assertions, and rerun them as ordinary tests. Remove obsolete comments and
any flag left with no users in the Symbol cases. Retain the expected failure for each as-yet failing
test. Exercise the full affected files, including their controls. Keep the baseline writer and its
refusal rules unchanged. Record the observed scope and any remaining failure.

## Scope

Promote 24 tests in the 13 files below. The remaining generator prototype assertion
shares its file with a strict immutable write regression, which failed on main for
an independent reason. [Fix the write and restore that assertion together](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10431-strict-self-addition).
The expected TypeError must remain observable.

## Files

- `tests/issue-1164.test.ts`
- `tests/issue-2682.test.ts`
- `tests/issue-2967-engine-convergence.test.ts`
- `tests/issue-3146-standalone-iterator-statics.test.ts`
- `tests/issue-3518-promise-getter-capture.test.ts`
- `tests/issue-3776-es5-isfrozen-intrinsics.test.ts`
- `tests/issue-4295-runtime-user-class-method-dispatch.test.ts`
- `tests/issue-4297-conditional-closure-parameter-boxing.test.ts`
- `tests/issue-4759-module-namespace.test.ts`
- `tests/issue-5269-symbol-description.test.ts`
- `tests/issue-5334-rest-param-callable-runtime-bridge.test.ts`
- `tests/issue-6875-extern-get-native-string-receiver.test.ts`
- `tests/issue-7020-literal-expando-bag-tuple-isarray.test.ts`

## Verification

All 132 tests in the 13 files passed together on Node 25.9.0. This includes
four original Object.isFrozen harness rows and the standalone module namespace
row. The complete Test262 corpus did not run locally.

One parameterized assertion now covers all Symbol controls and observations,
including the zero-import check. The module namespace case names its only
target directly. No compiler, expectation value or baseline writer changed.
A complete root suite on main is still required to establish the baseline.
