---
id: 9331
title: "RegExp: a repeat above 1000 compiles, the limit counts what a pattern expands to"
status: wont-fix
duplicate_of: 9409
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [9149]
assignee: "ttraenkler/npm-corpus"
---

# js-yaml's `/^[\s\S]{1025}/u` was refused

A bounded repeat is expanded to copies, and a bound above 1000 was refused, whatever the atom. Nested repeats were not
counted together, so `(?:a{1000}){1000}` was taken and would have made a million copies.

## Result

Issue 9409 landed first and limits the instructions of a whole pattern in both compilers, so js-yaml's pattern compiles on
main. The counter of this issue is left out: two limits for one thing would be a duplicate.
