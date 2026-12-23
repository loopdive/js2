---
id: 8075
title: "Standalone: Error `options.cause`, Error-subclass field initializers, bare AggregateError"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
task_type: bugfix
area: runtime, codegen
language_feature: error-objects
goal: architecture
sprint: current
parent: 8057
---

# #8075 — Standalone gaps in Error objects

Found by [#8066](./8066-standalone-tests-half-b.md) while retargeting root tests
to `--target standalone` (slice 2 of #8057). Each case passed on the JS host.

## Gaps

1. `new E(msg, { cause })` does not install an own `cause` property, for every
   native Error constructor.
2. Field initializers of a class that extends `Error` (including a `name`
   field) are not applied to the instance.
3. Bare `AggregateError` is not the same value as `globalThis.AggregateError`.

## Tests kept as `it.fails` (marker `standalone gap #8075`)

| File | Cases | Gap |
|---|---|---|
| tests/issue-5159-error-options-cause.test.ts | 22 (2 per constructor × 7 in a loop, plus 8 named) | 1 |
| tests/issue-6844-error-subclass-field-initializers.test.ts | 4 | 2 |
| tests/issue-4394-ambient-error-ctor-value-read.test.ts | 1 (AggregateError row) | 3 |

## Implementation Plan

- Gap 1: install `cause` in the shared Error construction path of the native
  runtime (one place for all seven constructors), per ES2022 InstallErrorCause.
- Gap 2: run the derived-class field initializers after the `Error` super call
  returns, as for any other base class.
- Gap 3: bind the global `AggregateError` identifier to the same native
  constructor value the global object holds.
- Acceptance: the cases above pass as plain `it` on standalone; no host import.
