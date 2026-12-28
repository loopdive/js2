---
id: 10350
title: "Resolve the December 28 Native Test262 failures"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
task_type: bugfix
area: compiler
goal: correctness
assignee: "ttraenkler/codex"
loc-budget-allow:
  - src/stdlib/generated/intl-library.ts
---

## Problem

The [Native report](https://js2.loopdive.com/benchmarks/report.html?backend=native&edition=overall%2Bproposal)
at 4bebb953a recorded 11 failures and eight compile errors across 54,111
files. The three indexOf cases were already fixed on main by 57fbf9f4f2.

## Implementation Plan

- Derive the native observer's optional hooks from the program exports.
- Preserve early errors and resolve host-provided module source objects through
  static re-exports and dynamic imports.
- Fix string element lookup, legacy function arguments and Annex B escapes.
- Reuse the embedded runtime for computed eval text. Keep the harness's
  strictness helpers in their own Script.
- Store large string tables as data and cache the last best-fit selection
  across time zones. The size allowance covers the generated Intl bundle
  rebuilt by scripts/build-intl-library.mjs from the FormatJS source.

## Results

All 19 reported cases and four related tests passed on Native, Linear and
WasmGC with the 1024 MB worker heap and standard compile timeout. There
were no skips. All 107 focused regression tests passed, including six new
cases. The upstream Test262 tree is unchanged. The full suite was not run.
