---
id: 7705
title: "Update 14 root-test expectations that src-only PRs made stale"
status: done
created: 2026-12-03
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [7706, 7707]
---

# Stale Prepared-path expectations on main

Triage on origin/main 4a72c98d (2026-12-02) found 18 failing rows in six root test files. Every row passed at
28ca865e. A first-parent binary search per row named the breaking merge. Two rows are a real regression (#7706). The
rest are expectations that later PRs made stale by improving the compiler, without touching the test file; CI runs
only the root test files a PR changes (#7707). #7716 has since removed the #7579 row, and #7735 the fa "`arguments`
in the body" row (#7651; covered by tests/issue-7562-prepared-arguments.test.ts).

## Implementation Plan

Test-only. Each row keeps its file and takes the shape of its neighbours (an agreement row next to agreement rows).

| File, row | Broken by | Now | Change |
|---|---|---|---|
| issue-7487, 5 × "an early error only the compile's gates report", 3 × "no source for an HTML-like comment" (Function), "keeps today's refusal for a site that is none" | #7624 | still refused, by the built-in `Function` caller: `dynamic operation Function(…) (dynamic code) has no Prepared intrinsic` | one constant `NO_DYNAMIC_FUNCTION`; `NO_SITE_PLAN` stays for the shadowed-`Function` row |
| issue-7487, "keeps the eval texts when a Function text fails" × 2 | #7662 | `Function("return arguments[1]")` lowers, so it no longer fails | a body that still does not lower: `Function("b = 1", "return b")` |
| issue-7354-o1, "a var refuses by name" | #7616 | compiles, agrees with node (5) | agreement test |
| issue-7354-t2, "refuses typeof Date" | #7645 | `typeof Date` is "function" | Date leaves `UNPROVIDED`; agreement test |
| issue-7354-l0b, "ends at the run-time abort … extra argument" | #7647 | agrees with node (2) | agreement test |

Not included: the two #7487 rows PR #7730 changes (not merged when this was pushed).

Acceptance: the five files pass except the two `anonymous` rows (#7706); no assertion is weakened (a refusal row
becomes an agreement row with node's answer, or keeps its exact message).
Code quality: no new helper; each changed row matches its siblings.

## Result

Five files (four after the merge of main): 200 of 202 rows pass on 0f7f9424 + this change; the two failures are #7706's.

## Review

Fresh-context adversarial review (2026-12-03): no blocker. Fixed: `NO_SITE_PLAN` reused by the shadowed-`Function`
row; an unused `abortsAtRunTime` import; stale comments (o1 describe, two #7487 "today's refusal" notes). The fa
fixes (a tighter agreement row, a comment) were superseded by #7735 at the merge of main.

## Merge of main (2026-12-03)

Main's #7735 removed the fa row this PR had turned into an agreement test, pointing at
tests/issue-7562-prepared-arguments.test.ts, which covers it; the file takes main's version (no duplicate row).
