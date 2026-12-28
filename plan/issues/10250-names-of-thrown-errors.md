---
id: 10250
title: "A command names an uncaught error that only its constructor names"
status: done
created: 2026-12-28
completed: 2026-12-28
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: runtime
language_feature: exceptions
goal: test262-conformance
related: [9157, 9346, 9509]
---
# #10250 — A command names an uncaught error that only its constructor names

## Problem

    function Own(message) { this.message = message; }
    throw new Own("");

A WASI command (`target: "wasi"`, or `target: "linear"` with `environment: "wasi"`) and a native program ended with status 1,
and an empty line on the error stream. Such an error has no `name`. test262's `Test262Error` is one, so a runner that reads
the output cannot tell it from others: 14 files that expect it. js2's own runner reads the value and passes them.

## Implementation Plan

- `src/runtime/platform/wasi/thrown-report.ts` asks for `THROWN_SLOT.constructorName` where the value has no text in
  `THROWN_SLOT.name`, the rule that `irThrownText` (`src/shared/contracts/native-output.ts`) has. The slot was there.
- An empty name stays left out, and a class that inherits the name `Error` is still called that, as Node does.

Acceptance: a line that names the constructor on WasmGC, linear memory and native, and no second rule for the names.

## Results

- `tests/issue-10250-names-of-thrown-errors.test.ts`: 12 of 12, on WasmGC and linear memory.
- `js2 file.js --native` of a program with `Test262Error` writes `Test262Error` and ends with 1.
- The 14 files pass in js2's runner on WasmGC, linear memory and native before the change; it reads the value itself.
