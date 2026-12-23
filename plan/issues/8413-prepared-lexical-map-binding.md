---
id: 8413
title: "Prepared IR path: a top-level let or const holding a Map"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [4461, 7831, 7933]
---

# #8413 — `const m = new Map()` at the top level

## Problem

`const m = new Map(); m.set(1, 2);` at the top level of a script is a compile error on the Prepared path: "whole-program
source storage has no typed carrier for native-map". With `var`, or with a Set or a WeakMap, the same program runs. The
module-binding resolver names the ordinary pipeline's `$Map` struct (#4461) before it asks for the home of a pipeline
that owns its globals (#7831). In the official run on `16b7a835aa` (2026-12-21) 17 files stop at that message.

## Implementation Plan

`src/ir/prepared-program/program-source.ts` stops enabling `allowNativeMapStorage`. The option admits a `$Map` struct
slot, which `program-source-globals.ts` refuses for every binding, so it never served a program here. Without it the #7831
arm gives the binding the dynamic carrier, as it does for a Set. The ordinary pipeline sets the option itself and stays
the same.

**Code quality.** One line removed, no new condition, no carrier for `$Map` in the whole-program storage.

## Acceptance criteria

- A top-level `let` or `const` Map agrees with node, also read in a function and reassigned.
- No pass lost on at least 300 related files.

## Result

2026-12-22: none of the 17 files stops at the refusal any more, and none passes with this alone. They reach their next
cause: 7 `Map.groupBy`, 4 `[...set]` (PR 8339), 3 the Set methods (#8407), 3 BigInt literals (PR 8397). With PR 8339 and
#8407 added, the 7 Set files pass. 330 of 330 related passing files still pass.
