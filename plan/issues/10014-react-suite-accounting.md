---
id: 10014
title: "Distinguish scored React tests from executed Wasm callbacks"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: bug
area: tooling
goal: npm-library-support
language_feature: modules
horizon: s
sprint: current
related: [9760]
---

# Report React tests that the compiler could not run

A local replay of React DOM 19.2.6 program 4 exhausted its 6,144 MiB worker
heap after 237.670 seconds. All 28 files produced native results. After gating,
2,024 cases counted and no Wasm module reached execution. The card used the
scored count as the execution count. The playground lost the compiler error
because the program label differs from each source file name.

## Implementation Plan

- In `tests/dogfood/react-jest-suite.mjs`, account for native admissions and
  matching Wasm outcomes at the per-file boundary. Preserve the denominator,
  gated exclusions, program counts, and the original diagnostic once per program.
- In `scripts/generate-npm-compat-report.mjs`, use the measured execution count
  on React cards and preserve the fallback for older reports. Reuse the
  playground's existing compile-failure classification.
- Exercise grouped failures, successful and failing callbacks, gated tests,
  native failures, missing or mismatched outcomes, and historical reports in
  `tests/issue-10014-react-suite-accounting.test.ts`. Check the saved local
  program 4 result without recompiling. Keep the existing suite inputs,
  worker budgets, and other package reports unchanged.
- Replace the obsolete inline workflow assertion in
  `tests/dogfood/npm-compat-upstream-sources.test.ts` with subprocess checks
  of `scripts/check-npm-compat-artifact.mjs` on isolated report and pin files.
  Verify that a measured zero-execution row passes while missing results and
  pending adapters stop promotion.

## Result

Each scored case with a matching name, registration index and boolean Wasm
outcome counts as executed. A failed assertion counts as executed. A missing
outcome, failed compilation, invalid binary or fatal module error supplies no
such evidence. The report keeps all native admissions. A compile failure now
has a short message on the first affected case in each file for the playground.
The full diagnostic stays in the program's compile details. Older reports
without an execution count retain the previous card behavior.

Replayed two saved local Node 25.9.0 results for the same 28-file standalone
program, SHA-256 `ac98e1a8e3777234527592576614046392f1341ff46ca66383b1b4350d8233a2`.
Neither replay ran a compiler. These are counts for program 4 only.

| Original worker heap | Scored | Executed | Passed | Compile failures |
| --- | ---: | ---: | ---: | ---: |
| 6,144 MiB | 2,024 | 0 | 0 | 2,024 |
| 10,240 MiB | 2,024 | 2,024 | 1,646 | 0 |

The first result retained the full original error and produced 28 short
file diagnostics. In the second, all test names and verdicts matched the
original report, including 378 failed cases.

## Verification

- `tests/issue-10014-react-suite-accounting.test.ts` passed 5/5 controls
  with one Vitest worker. These cover a grouped heap failure, mixed programs,
  completed and historic reports, missing or mismatched outcomes, invalid
  binaries, fatal runtime errors and execution timeouts.
- Three selected `tests/dogfood/react-upstream-suite.test.ts` checks passed
  for browser globals, checkout validation and the source pin. No heavy
  upstream suite ran.
- `tests/dogfood/npm-compat-upstream-sources.test.ts` passed 8/8. This
  replaces a failing check for inline code removed before `32591eeb4a3e4`.
  Three subprocesses ran the real artifact checker with 21 rows and an
  isolated suite pin. Missing and pending results each exited 1 with the
  expected diagnostic. A measured 0 of 2,024 with zero executions exited 0.
  A separate check verifies that refresh calls promotion and promotion runs
  the checker. The workflows and checker remain unchanged.
- Both focused files passed together (13/13, one worker). Prettier,
  Biome lint and `git diff --check` passed.
