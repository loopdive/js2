---
id: 9971
title: "Index source rewrites, lifted unit provenance and global storage in large graphs"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
language_feature: modules
horizon: s
sprint: current
related: [3518, 7354, 9733, 9970]
---

# Index the repeated lookups in Prepared compilation

## Problem

The published Jest 30.4.2 entry resolves to 604 files. While compiling that graph on
`eb07acfabd11e` with Node 25.9.0, samples showed path normalization in `written`,
linear searches for lifted source units, a function-by-global scan for initial stores,
and repeated owner and binding searches in `assertGlobalStorage`. The latter took
22% of samples in one 15-second window. This is a phase observation only.

## Implementation plan

- Retain the first original path per normalized key across text rewrites. Reuse the
  existing inventory index that rejects duplicate unit IDs for checking lifted bodies.
- Collect each owner's dynamic globals in source order. Retain the no-op when no
  dynamic globals exist. Evaluation-only globals get no additional store.
- Index typed input records separately from the trusted producer. A second occurrence
  permanently invalidates that key. Check references, ownership, terminal data and TDZ
  pairing as before. Index a startup's declarations only when a global needs them.

## Results

A lookup-only replay of one pass over the 604 actual keys, in reverse order, returned
the same keys in six alternating pairs. Normalizations fell from 365,420 to 1,208.
The medians of the two wall times were 599.50 ms and 1.25 ms on a busy machine.
This does not predict the total compile time or the execution speed of Jest.

- [Source rewrites and lifted provenance](../../tests/issue-9971-prepare-source-keys.test.ts)
  and [class forms](../../tests/issue-9733-written-class-forms.test.ts) passed 6/6.
- [Global owner admission](../../tests/issue-3518-typed-program-preparation.test.ts) and
  [dynamic storage](../../tests/issue-7354-h-script-var-dynamic-home.test.ts) passed
  12/12 focused checks, including duplicate records, mismatched identities and a count
  of ownership queries. Typecheck passed. No full Test262 run locally.
- The full dynamic storage suite also exposed a stale JavaScript diagnostic expectation.
  The original assertion failed on unchanged `eb07acfabd11e`. Check the TypeScript refusal
  on a TypeScript file, and execute the JavaScript assignment to verify the resulting value.
