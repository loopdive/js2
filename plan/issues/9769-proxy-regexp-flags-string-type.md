---
id: 9769
title: "Prepared path: a program on a compiled library is invalid WebAssembly (`RegExp.prototype.flags` of a Proxy)"
status: done
assignee: ttraenkler/es5-rest
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: critical
horizon: xs
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: regexp
goal: spec-completeness
sprint: current
related: [9738, 8635]
---

# #9769 — `flags` of a Proxy in a compiled library

## Problem

Since #9738 (main 4aaf35b54d) `tests/issue-8635-program-on-compiled-library.test.ts` fails: the module does not
validate, because `__realm_builtin:proxy-regexp-flags` leaves an externref where a native string is declared. The
tests of #9738 ran no program on a library.

## Implementation Plan

`src/ir/program/proxy-regexp-flags.ts`: the arm of an absent flag answered the text so far through `carried`, which is
of the carrier's type, in a branch of the type string. The branch now answers only the letter or the empty text, both
strings, and one `concat` after it joins them. The nested arm goes away.

**Acceptance criteria.** The test above passes, and the test of #9738 still does. Code quality: the file gets shorter.

## Result

Both tests pass (2026-12-26, main 38b896af52 with this change).
