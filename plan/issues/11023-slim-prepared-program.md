---
id: 11023
title: "Consolidate repeated decisions in the physical setup plan"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex-slim
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: compiler
goal: maintainability
---

## Problem

At 6fe3b0ba91 the middle layer exceeds its weekly ceiling by 458 code lines.
The physical setup plan has 1,427 lines. Repeated decisions here should share
one implementation without changing any emitted program or diagnostic.

## Requirements

- Hold only `src/ir/prepared-program/program-physical-plan.ts`, this issue and
  the formatter census suite named below.
  Reduce both measured code lines and file length with a coherent abstraction.
  Shrink any over-limit functions touched. No grants, no new oversized units,
  no removal of checks, fallback behavior or unused fast paths.
- Preserve ordering, ABI identities, failure behavior and all compiler outputs.
  Check relevant focused tests, quality gates and before/after hashes and
  diagnostics for the 805 prepared proving programs. Report any throws or
  refusals separately. No speed claim from unmeasured workloads.
- Independent review checks correctness, generality, placement and the proof
  before release. If a safe reduction cannot be shown, report the blocker.
- Restore the real formatter in `tests/issue-7354-str2c-formatter-census.test.ts`
  on both snapshots. Keep the positive control and every refusal assertion.
  Check all 616 primitive fields individually and run the complete suite twice.

## Plan

Find one repeated construction or validation sequence, factor its common
semantics, compare with the baseline, and record before/after sizes and results.

## Result

The string and formatter plans share the check for reusing an existing ABI
entry. The recipe must match except for the entry's display name and order.
The entry itself stays in the plan. Carrier checks share a sealed ABI context
and supplemental declarations share one scan of the runtime anchor's entries.
The callers retain their checks for scratch, AnyString and overflow, with
their original diagnostics and validation order.

Compared with `6fe3b0ba91`, the file at SHA-1 `d7d54e8b819a99e0a33fd2e5275feaf24d8d6469`
went from 1,427 to 1,404 lines and from 1,201 to 1,173 code lines by
`scripts/lib/line-counts.mjs`. The touched functions over 80 lines shrank.
`nativeStringSetup` went from 133 to 116 lines, `nativeFormatterSetup` from
99 to 89 and `physicalSignatureConverter` from 83 to 71. No grant was used.

The lead independently checked the placement and general rule, then compared
805 prepared proving programs against that base. All 781 binary SHA-256 hashes
matched. The 23 refusals and one intentional duplicate name exception also
matched. Both reports have SHA-256
`973955b8fb322c180cc1af13c07eccf4f5d55552e3a1a39314a246e067dfd72c`.
This compares compiler output and diagnostics. No timing claim is made.

On Node 24.24.0, all 144 tests in six suites passed, including
`tests/issue-3518-native-string-value-abi-planning.test.ts` and
`tests/issue-3518-native-number-format-resources.test.ts`. The others cover
string output joins, number format requirements, emission replanning and
physical slots. `scripts/hooks/quality-ratchets.sh origin/main --all` exited 0.

## Formatter census follow-up

Before the fixture repair, 26 of 426 tests passed on each snapshot.
The same 400 failed with identical diagnostics. An extra base run with examples, fixtures and
test262 at `3bdf15a6e2` gave the same result. In a standalone WasmGC compile
on each snapshot, the suite's inline `g(1.5)` produces no `nativeNumberFormat`
for the tests to modify. The control `g([1.5][0])` produces one on both.
With that input the formatter has 616 leaves. The previous count of 588
stopped the test before it could check any of the individual mutations.

The repaired test file (SHA-1 `08ccd2cc08a5eceae717d08a641fbf823cab339c`)
passed all 426 tests on both the main snapshot `6fe3b0ba91` and the refactor
`ec3d4bbe3b` under Node 24.24.0. The suite now checks that the original
formatter setup is accepted and that each of its 616 fields, changed alone,
is rejected. The lead reviewed the new input and the field count check.
The test file went from 1,162 to 1,161 lines and from 1,038 to 1,037 code
lines by the same measures. Production code did not change in this follow-up.
