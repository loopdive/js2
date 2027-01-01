---
id: 10646
title: "Keep all Symbol description cases distinct in the CI report"
status: in-review
sprint: Backlog
created: 2026-12-30
updated: 2026-12-30
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: test
area: testing
goal: ci-hardening
parent: 10428
related: [5269, 6783]
assignee: "ttraenkler/codex"
---

# Keep all Symbol description cases distinct in the CI report

## Evidence

After [the root test update](https://github.com/loopdive/js2/pull/10225), the
[December 30 main reports](https://github.com/loopdive/js2/actions/runs/52776630940/artifacts/18273293899)
contain 12 distinct passing entries for `tests/issue-5269-symbol-description.test.ts`.
The file has 15 controls. At `7c947d443a2e`, Vitest 3.2.7 passed all 15, but
`it.each` formatted four different `$name` values as the same truncated title.
The root reporter keys each assertion by file and full name. The four results
therefore occupied one entry in the passing set. This reporting defect is
independent of the other files that prevented the full suite from being scored.

## Implementation Plan

Use one list of controls and register each full title directly. Keep each
standalone input, the expected result and the check for zero host imports.
Run the file with `scripts/lib/known-failures-reporter.mjs` and feed the result
to `summarizeReport` from `scripts/equivalence-gate.mjs`. Require 15 tests, 15
distinct passing entries and no failures. Check that failing one of the four
cases in a copy of the report leaves the other 14 independently identifiable.
Do not change the reporter or any baseline.

## Verification

On Node 25.9.0 with one worker and the root suite's JSONL reporter, all
15 controls passed before and after the change. The number of distinct
passing results rose from 12 to 15. All 15 control objects have identical
source text before and after, including the expected values. In four copies
of the report, marking a different accessor case as failed each time left
14 distinct passes and one failure named by its full title. Previously the
failed title also appeared in the passing set.
