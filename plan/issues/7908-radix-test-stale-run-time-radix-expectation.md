---
id: 7908
title: "issue-7350-b3e-number-radix is red on main: it expects the run-time radix abort that deb8b819 replaced"
status: done
completed: 2026-12-07
assignee: ttraenkler/T-main-red2
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: tests
goal: ir-full-coverage
sprint: current
related: [7350, 7557, 7655, 7699, 7777, 7901]
---

# #7908 — The radix test expects the old run-time radix abort

## Problem

`tests/issue-7350-b3e-number-radix.test.ts` fails 7 tests on main. #7699 and #7777 recorded the same 7 as failing on
their base trees. deb8b819 (2026-11-29, #7557) made the Prepared `Number.prototype.toString` read a radix that is not
a compile-time constant at run time. Since then:

- the abort's name is "with a run-time radix that is no integer from 2 to 36", not "with a non-constant radix"
  (6 rows: the string `"16"`, a `valueOf` radix and a throwing `valueOf` radix, each at both levels);
- a script `var` radix holding 16 prints `ff` like node instead of aborting (1 row).

The test still expected the pre-deb8b819 behaviour.

## Implementation Plan

Test-only, in `tests/issue-7350-b3e-number-radix.test.ts`:

- `ABORT.nonConstant` takes the current abort name.
- The "a variable radix" row leaves the abort table and joins `AGREEING`, which checks it against node at both
  levels. This replaces the function-level-only row "a function's variable radix is its constant".
- (Review) A script `var` radix of 37 at module level is the named abort. It is the file's only row for the
  numeric run-time branch; inside a function the radix is a constant, which gives the RangeError instead.
- Correct the header and `VARIABLE_RADIX` comments.

**Acceptance:**

- the 7 rows pass;
- no other row of the file changes verdict;
- no `src/` change.

## Result

Local runs on Node 22.23.5, main `59194d0e`, 2026-12-07:

- The "named run-time aborts" block passes 24/24. That includes the 6 renamed rows and the variable radix at both
  levels.
- Whole file: 66/66 pass, against 58/65 on the unchanged file. The 6 renamed rows go from failed to passed.
- The old "a variable radix" abort row and the function-only row give way to "a variable radix of 16" at both
  levels, which passes.
- "a script var radix of 37" is new, and passes.
- No other row changes verdict.
- Review points not taken:
  - a fraction under a run-time radix: a new behaviour probe, not part of the stale expectation;
  - renaming `ABORT.nonConstant`: the source keeps the same name.
