---
id: 9396
title: "console.log of a standalone module shows nothing in the JavaScript that runs it"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: runtime
language_feature: console
goal: standalone-mode
---

# #9396 — `console.log` of a standalone module shows nothing in the JavaScript that runs it

## Problem

A standalone module has no import to print through. It keeps the text of its `console` calls and hands it out by
`__stdout_prepare` and `__stdout_char`. Only the playground and the test262 runner read these. A program that is compiled
with the package's defaults and run with `importObject`, `wrapExports`, `wrapCompiledExports` or the generated
`.imports.js` prints nothing at all, and nothing says why.

Measured on main cce16e7da5 (2026-12-25) with the packed package: a script that logs three lines at its start leaves the
console empty, on the IR path and on the legacy path, while `__stdout_prepare` answers the length of the right text.

## Implementation Plan

- `src/runtime/console-output.ts` (new): `printConsoleOutput(exports, print?)` shows the whole lines that are new since
  the last call. What was shown is kept per module, so the entry points below can all call it without a line twice.
- It reads through `printedText` of `src/shared/contracts/native-output.ts`, which gets a start position.
- Called where the module's code has just run:
  - `wrapExports` (what the start printed) and the `__setInstance` hook of `importObject`;
  - `ValueBridge.checkpoint` (after each call of an export and its promise jobs), `settleAfterCall` (timers, page
    events), the delayed microtask checkpoint of the legacy path;
  - before an error leaves the module.
- `wrapExports` gets the option `print`. The playground uses it instead of its own reader and its 100 ms poll.
- Removed on the way: the second microtask checkpoint in `wrapExports` (its `afterCall` makes the same one), four copies
  of the same `Object.defineProperty` in `src/index.ts`, the playground's `flushStdout`.

Acceptance: each line appears once and in order for start, call, promise job, timer and error, on both compile paths; the
emitted modules do not change; `src/runtime.ts` stays within its line budget; one reader of the text in `src/`.

## Result

`tests/issue-9396-console-output.test.ts`, `tests/playground-full.test.ts` and `tests/playground-example.test.ts` pass.

## Limits

- A module that throws while it starts has no instance, so what it printed before is lost. With `deferTopLevelInit` and a
  call of `__module_init` it can be read.
- Calls of the raw `instance.exports` show their text with the next wrapped call, timer or page event.
- `console.error` text arrives in the same stream as `console.log`.
- The module keeps all text it ever printed, which is older than this issue, and copies it when it is read after new
  text. Measured on 2026-12-25 with one line per call: 5,000 calls take 0.1 s, 20,000 more 3 s. Calls that print
  nothing cost 0.13 µs. A program that prints for long needs an export that empties the text; that changes every
  module that prints, so it is not part of this fix.
