---
id: 7912
title: "issue-7363-eval-source-admission is red on main: an eval text's undeclared-global read lowers since #7706"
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
related: [7363, 7706, 7737]
---

# #7912 — The eval-admission test expects the refusal that #7706 removed

## Problem

On main `2f3b1b62`, `tests/issue-7363-eval-source-admission.test.ts` fails both rows of "a text that reads an
undeclared global joins" (with semantic diagnostics and with `skipSemanticDiagnostics`). The rows expected the compile
to refuse with `identifier "undeclaredX" is not in scope in <module-init>`. Now the compile succeeds and reports no gap.

## Measurements

- Bisect along main's first-parent history: the first bad merge is `edf1ee04`, #7737 (issue #7706, 2026-12-03, "a
  literal dynamic-code site hides no global write"). Its parent passes.
- That change is intended:
  - #7706 lets `absentProgramGlobal` prove a name absent next to a literal eval site whose text the program holds.
  - So the text's read of `undeclaredX` lowers to the absent-global read, a ReferenceError.
- Probe on main under both settings: `try { eval("undeclaredX") } catch (e) { e instanceof ReferenceError }` compiles
  and holds, as in node.

## Implementation Plan

Test-only, in `tests/issue-7363-eval-source-admission.test.ts`:

- The two rows run a program that catches the text's ReferenceError and throws if it is not one.
- Node must run that program without throwing (`runInNewContext`).
- The Prepared program must compile, join the text as `<eval:0>.js`, and run its startup without throwing (`sourcesOf`).
- The comment gives the new reason (#7706).

**Acceptance:**

- both rows pass under both settings;
- the rest of the file is unchanged and green;
- no `src/` change.

## Result

Local run on Node 22.23.5, main `2f3b1b62`: the file passes 36/36.
