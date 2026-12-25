---
id: 9134
title: "A program with a large realm fails to compile when its start leaves too few steps for reading its objects"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
goal: npm-library-support
related: [9059, 8983, 8549]
---

# #9134: reading the objects of a finished start costs no steps

## Problem

Since #9059 a WasmGC program's top-level code runs while compiling. On main with #8983, Node's `primordials.js`
(24.24.0, without its reads of `eval` and `Atomics`) does not compile any more:

```
Binary emit error: RuntimeError: unreachable
    at Object.typeOf (src/backend/wasmgc/startup/object-readers.ts:90:25)
    at readStartedHeap (src/backend/wasmgc/startup/started-heap.ts:99:12)
```

`evaluateStartup` added the functions that read the objects first and the step limit second. So each read took steps
from what the program had left. The function that finds an object's type has a branch for every record type of the
module and costs thousands of steps per object. The start itself was within its limit; the reading then went over it,
where nothing catches the trap.

## Implementation Plan

- `src/backend/wasmgc/startup/evaluated-startup.ts`: limit the program first, then add the readers. The limit's own
  global and functions come after those of the program, so no index moves.
- Reading stays bounded: `readStartedHeap` stops at `room` values.
- No new module and no new branch. The linear backend reads its memory from outside, so it has no such functions.

Acceptance: a start that uses its steps to the last one still gives a module that begins with its objects;
`primordials.js` compiles; programs that compiled before give the same bytes.

## Result

- `tests/issue-9134-startup-reading-is-not-charged.test.ts` fails with the error above without the change.
- `primordials.js` on the branch of #8983, merged with main (6a7d4ecfd2), with this change: compiles in 43 s to 1.95 MB, and 28 of 29 sample
  checks equal Node. The one left is `NumberParseInt`.
