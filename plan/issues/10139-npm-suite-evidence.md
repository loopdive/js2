---
id: 10139
title: Report real upstream suite counts and Prettier file results
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
sprint: current
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [3977, 3995, 4575, 10067]
---

## Reproduction

The c6ae3daf npm compatibility data records 151 passing Prettier cases
but the package detail calls its test adapter unavailable. Lit passes
652 scored cases yet its recorded rate and registered count are null.
The adapter emits extraction.testsRegistered and results.scored. The
card builder reads fields from a superseded report format.

## Implementation Plan

Use one suite accounting helper in scripts/lib/npm-compat-playground.mjs
for the standard upstream runner, Prettier and Lit in
scripts/generate-npm-compat-report.mjs. Use the existing per-file
playground builder for Prettier. Separate executed cases, selection,
registration sites and native failures. Derive the percentage only from
valid positive denominators and preserve the package entry and benchmark
status independently. Retain the Lit barrel warning and the pinned
source information.

Render measured cold Node and Wasm times in the package detail alongside
the warm comparison. Expose package compilation time, validated size and
diagnostics in website/components/npm-compat-chart.js. Keep the existing
selectors, history and speed definition. Check the real DOM via
tests/issue-10067-npm-coverage-view.test.ts. Keep the native exclusions in
tests/dogfood/react-jest-suite.mjs separate from unavailable infrastructure
and cover this with tests/issue-10014-react-suite-accounting.test.ts.
Move the per-case execution count to tests/dogfood/upstream-suite-runner.mjs
so every standard adapter records completed callbacks, even for mixed outcomes.

Exercise the common helper and real generated file rows in
tests/issue-10139-npm-suite-evidence.test.ts. Include table expansion,
deferred files, native failures and a missing denominator. Verify against
the pinned Prettier suite and an existing Lit report. Do not copy scores
into published artifacts or use a package-specific fallback.

## Verification

On c6ae3daf, 116 tests in 14 files passed including the standalone
upstream runner, React admission controls and the chart in jsdom. The
pinned Prettier 3.8.1 run completed 151/151 on both sides. All 20 files
have source links. Four files and 11 registration sites are deferred.

Replaying the complete Lit report retained 652/652 scored cases from 687
registrations. It exposes 35 native failures and eight files without
results. One of the 50 registering files has only native failures. No
full Lit rerun or new Lit score is claimed.

Reconstructing 19 suite inventories from the committed file-level rows
recovered the card totals for all 6,016 scored cases. Thirteen previous
playground totals counted files as tests. TypeScript now has 731 instead
of 980 and Jest has 356 instead of 563. The chart rendered 24 compilation
times, 21 binary sizes, six warnings for explicitly throwing code, and
all 22 measured pairs for both warm and cold calls. No CI artifact edited.
