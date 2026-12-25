---
id: 8320
title: "Keep opaque Acorn parse exceptions in the npm compatibility report"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-21
updated: 2026-12-25
priority: medium
horizon: s
feasibility: low
task_type: bugfix
area: tooling
goal: self-hosting-dogfood
related: [1710, 3729, 7682]
---

# Keep opaque Acorn parse exceptions in the npm compatibility report

The Acorn dogfood harness could abort the website report when a compiled
fixture threw an opaque WasmGC value and the catch block called `String()`
on it. It also used the rendered text to decide whether parsing threw, so an
empty error message could fall through to the AST comparison.

Use the shared exception formatter and record `compiled-parse-threw` directly
in the catch block. Keep empty messages and continue with the remaining
fixtures. The focused harness tests exercise a real opaque WasmGC value,
an empty error message, and thrown `undefined`.

## Verification

- The npm compatibility generator on main `16b7a835aa` with the harness fix
  wrote the Acorn partial report. All seven dogfood fixture errors remained
  visible. The official suite passed 1 of 3,518 cases and the package
  remained classified as divergent. Its reported failures include an
  illegal cast in `__closure_bag_lookup` reached from `getOptions`.
- Both standalone lanes verified O4 and matched the expected checksum
  `422`. The dynamic lane supplied its input after compilation. The
  checksum validates the benchmark workload independently of the
  compatibility suite; Prepared timing results are tracked under
  [Acorn at V8 optimizing-tier speed on the IR path](7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 8388 (`1a4b9638f5`, 2026-12-21); covered by `tests/dogfood/acorn-harness-errors.test.ts`.
