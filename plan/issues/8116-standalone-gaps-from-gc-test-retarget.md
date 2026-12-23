---
id: 8116
title: "Standalone gaps found by retargeting gc-pinned tests (#8112)"
status: ready
created: 2026-12-17
updated: 2026-12-17
priority: medium
horizon: m
feasibility: medium
task_type: bug
area: compiler
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8112, 8117]
---

# #8116 — Standalone gaps found by retargeting gc-pinned tests

[#8112](./8112-gc-pinned-tests-failing-follow-up.md) moved the remaining
gc-pinned tests to the standalone target. These cases passed on the gc target
on main `dcec14cf` (Node 25, 2026-12-17) and fail on standalone. They are
marked `it.fails` with a `(#8116)` note, so each one turns red when it starts
passing: then drop the `.fails` (or the row from `eachWithKnownFailures`).

Clusters seen in the failure messages (85 cases):

- prepared presentation on the wasmgc backend answers
  `presentation-unsupported` (the `issue-3525-prepared-*` files: the rows
  were the gc/host presentation);
- a string or struct result crosses the JS boundary unreadable (`{}`): the
  file still instantiates without the standalone text bridge — moving it to
  `tests/equivalence/standalone-helpers.ts` may be all it needs;
- the rest: value or select-time differences per file.

## Implementation Plan

Per file: decide whether the case is a real standalone gap (fix in the IR or
shared runtime, standalone only) or a harness/expectation problem (fix the
test). Re-measure on current main first.

## Files (count of `(#8116)` sites)

- `tests/dogfood/marked-runtime.test.ts` (7)
- `tests/issue-3390.test.ts` (1)
- `tests/issue-3521-prepared-free-function-routing.test.ts` (1)
- `tests/issue-3522-ir-builtins-retirement.test.ts` (1)
- `tests/issue-3522-ir-class-compile-once.test.ts` (1)
- `tests/issue-3525-prepared-linear-early-return.test.ts` (2)
- `tests/issue-3525-prepared-mixed-presentation.test.ts` (7)
- `tests/issue-3525-prepared-pipeline-boolean-presentation.test.ts` (1)
- `tests/issue-3525-prepared-pipeline-presentation.test.ts` (6)
- `tests/issue-3525-prepared-wit-presentation.test.ts` (10)
- `tests/issue-3565.test.ts` (1)
- `tests/issue-3787-ir-string-fromcharcode.test.ts` (1)
- `tests/issue-3795-ir-dynamic-member-set.test.ts` (1)
- `tests/issue-6422-array-from-host-typed-array-view.test.ts` (1)
- `tests/issue-6875-extern-get-native-string-receiver.test.ts` (1)
- `tests/issue-7188-ir-only-presentation-internal-declarations.test.ts` (2)
- `tests/issue-7354-f0-dead-top-level-bindings.test.ts` (1)
- `tests/issue-7354-fa-function-values.test.ts` (1)
- `tests/issue-7354-str-strings.test.ts` (1)
- `tests/issue-7354-str2-to-string.test.ts` (1)
- `tests/issue-7354-t2-string-number-add.test.ts` (1)
- `tests/issue-7354-ty-typeof-comparisons.test.ts` (2)
- `tests/issue-7857-generator-select-refusal.test.ts` (1)
- `tests/issue-8043-standalone-nonextensible-grow.test.ts` (1)
- `tests/test262-prepared-entry.test.ts` (1)
