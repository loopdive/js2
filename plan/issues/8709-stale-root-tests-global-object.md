---
id: 8709
title: "Root tests of the global object that pinned aborts of an older main"
status: done
priority: medium
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
feasibility: easy
reasoning_effort: medium
task_type: test
area: ir
goal: standalone-mode
related: [7609, 7372, 8143, 8135, 7915, 7743, 7671, 8544]
---

# #8709: root tests of the global object that pinned aborts of an older main

## Problem

19 cases in 6 root test files fail on main `db1e1022` (2026-12-23, each file run by vitest). Pull requests do not run
root tests they do not change, so nobody saw it. Most expect a run-time abort or a refusal of a program that answers
by now.

## Implementation Plan

- Tests only, no source file.
- An expectation changes only where the program was run on main and gives node's answer; it then becomes a comparison
  with node, each with a wrong twin that must throw. The programs also read a declared `var`, so that "agrees" is not
  only `undefined` on both sides.
- A program that aborts where main answered before is no old expectation. It is named below, not turned around.
- For each case, the pull request that changed the behaviour, found by bisecting the first-parent history of main.
- Quality: the rows that agree join the list of agreements beside them; no second list with the same runner.

## Result

| File | Cases | Now | Since |
|---|---|---|---|
| `issue-7609-a1-global-object` | 2 | node's answer | PR 8247 (#8143) |
| `issue-7609-a1-kernel-seal`, descriptors | 3 | node's answer | PR 8015 (#7915) |
| `issue-7609-a1-kernel-seal`, prototype | 1 | node's answer | PR 8247 (#8143) |
| `issue-7609-a1-sealed` | 7 | node's answer | PR 8247 (#8143) |
| `issue-7609-global-object-for-in`, Annex B | 1 | the specification's order | PR 8247 (#8143) |
| `issue-7609-module-top-level-this` | 2 | an arrow has the top-level `this` | PR 7945 (#7743) |
| `issue-7372-undeclared-globals`, `with` | 1 | node's answer | PR 8239 (#8135) |
| `issue-7609-a1-kernel-seal` and `-sealed`, one compound row each | 2 | split, see below | PR 7635 (#7671) |

- **Annex B order.** For `if(true){function fresh(){}} for (var k in this)` main lists `fresh` first, node last.
  GlobalDeclarationInstantiation creates the bindings of Annex B functions before those of functions and vars, so main
  is right. The file already does the same for functions before vars.
- **What still aborts was kept as it was:** a descriptor with a script `get`, `Object.defineProperties(o, this)`,
  `Object.prototype.toString` of the global object, and the five other rows of the for-in file.
- **The two compound rows are a loss, not old expectations.** Each program converts an ordinary object to a string and
  also calls `Object.create`. Main answered `"[object Object]"` until PR 7635 and aborts since ("ToPrimitive of an
  object without a toString, in a program whose Object.create may leave a chain without the root"). #7671 names this
  cost and pins it in its own tests. Here every statement and every expected answer stays, in two programs: one without
  `Object.create`, one without the conversion. The gap itself stays open.
