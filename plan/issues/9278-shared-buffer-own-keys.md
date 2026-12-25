---
id: 9278
title: "Prepared path: the own keys of SharedArrayBuffer stop the program"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: low
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
es_edition: ES2017
goal: ir-full-coverage
sprint: current
related: [8547, 8365, 8812]
---

# #9278 — SharedArrayBuffer among the built-ins whose own keys are all known

## Problem

`Object.getOwnPropertyDescriptors(SharedArrayBuffer)` ended the program (`unmodelled:%SharedArrayBuffer%`), and so did
a write such as `SharedArrayBuffer.extend = 1`. It was the only built-in that stopped
`built-ins/Function/prototype/toString/built-in-function-object.js`, which walks the whole realm, once the test's own
function texts are supplied (#9279).

## Implementation Plan

- `SharedArrayBuffer` joins `COMPLETE_CONSTRUCTORS` (`src/runtime/contracts/realm-unlisted-members.ts`): since #8929 its
  catalog rows hold every own key of the constructor and its prototype. The test of #8547 compares them with Node's.

## Acceptance criteria

- The own properties of both objects are those of Node, and a member the program adds is kept.
- No test262 file is lost, and the bytes of the 805 comparison programs stay the same.

## Result

- `tests/issue-9278-shared-buffer-own-keys.test.ts`. In the test of #8812 the refused example is `DisposableStack` now;
  its row for `Array.fromAsync` is gone, as that write works on main.
