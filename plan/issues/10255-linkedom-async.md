---
id: 10255
title: "Wait for LinkeDOM custom elements and mutation observer tests in npm compatibility"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
assignee: ttraenkler/codex
priority: high
reasoning_effort: medium
feasibility: medium
task_type: implementation
area: benchmarks
goal: npm-library-support
sprint: current
---

## Implementation Plan

- In tests/dogfood/linkedom-upstream-suite.mjs, collect the three original
  whenDefined callbacks and return the observer test's asynchronous function
  result. Score the two files after their promises settle. Retain all original
  assertions and timers. Keep the two files that import private modules deferred.
- Reject partial execution against the measured assertion counts of LinkeDOM
  0.18.15. The native CommonJS suite executes 34 assertions in the custom
  element file and 13 in the observer file, of which 31 and 2 run synchronously.
- Add native controls in tests/issue-10255-linkedom-async.test.ts for incomplete
  execution and delayed failures, then compare the same 39 selected files on
  Node and standalone Wasm.

## Native verification

Node 25.9.0 passed 39 of 39 selected original files in the shared runner
without unhandled rejections or late errors. Repeating the run with the
last assertion forced to fail in each new file identified exactly those
two files. Offline controls using the pinned worker reject 33 of 34 and
12 of 13 assertions as incomplete and propagate late failures. Both
controls and the existing parseHTML driver test passed.

## Standalone verification

On 54cb14dc71e623 with this adapter, all 39 selected original files passed
on standalone Wasm and Node, including both asynchronous cases. No selected
file lacked a result. The inventory still reports both deferred CommonJS
files, for 41 files overall.
