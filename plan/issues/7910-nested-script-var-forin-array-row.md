---
id: 7910
title: "Main red: #7372's 'for-in head var over an array' refusal row is stale since #7579"
status: done
created: 2026-12-07
updated: 2026-12-07
completed: 2026-12-07
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: testing, ir
goal: ir-full-coverage
sprint: current
horizon: s
es_edition: ES5
assignee: ttraenkler/T-main-red
related: [7372, 7579, 7900]
---

# #7910 — a stale refusal row in `tests/issue-7372-nested-script-var.test.ts`

## Problem

On main be9fb8a2 (2026-12-07) `tests/issue-7372-nested-script-var.test.ts` fails 1 of 34: "refuses a for-in head var
over an array by name" expects `for (var key in [1]) {} if (key !== "0") throw 1;` to be refused with "resolver cannot
register vec for array literal". The program now compiles.

`git bisect --first-parent` with that row, between main a755911c (2026-11-28, passes) and 10de172d (2026-11-30, fails):
first bad merge a6a858f5, PR #7562 "#7579 Prepared array literals and computed member keys". The refusal the row pinned
is gone because #7579 brought array literals to the Prepared path; the file was not among that PR's changed tests.

The compiled program is correct. Through the Prepared entry with `JS2WASM_VALIDATE_PREPARED=1`, module-init returns
for `key === "0"`, `[5, 6, 7]` → `"012"`, `[, 1]` → `"1"`, `[]` (no iteration, `key` undefined) and an expando key
(`a = [1, 2]; a.x = 1` enumerates `0`, `1`, `x`), and throws for the wrong `key !== "1"`.

## Implementation Plan

Test-only. The refusal row becomes a row of the file's first node-agreement list (each program runs with node's answer,
which must return, and a wrong one, which must throw), and a second row covers a hole: `for (var k in [5, , 7])`
enumerates `"02"`.

Other tests pinning this refusal: none (grep for "register vec for array literal" and the program under `tests/`).

## Result (2026-12-07)

Base main be9fb8a2. `tests/issue-7372-nested-script-var.test.ts`: 1 failed / 33 passed on main; 35 / 35 with the
change on node 22.23.5 and 25.9.0.
