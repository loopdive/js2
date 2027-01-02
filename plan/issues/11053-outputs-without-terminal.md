---
id: 11053
title: "process.stdout has no hasColors and no getColorDepth where it is no terminal"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bug
area: npm-compat
goal: npm-library-support
parent: 11027
sprint: Backlog
---

# #11053 — The outputs of a program without a terminal

## Problem

Node gives `process.stdout` and `process.stderr` the methods `hasColors` and `getColorDepth` only where they are
terminals. js2 says that they are none (`isTTY` is `false`), but had both methods, which throw `js2 does not provide
process.hasColors`. So `stdout.hasColors?.()`, which asks whether the method is there, threw.

In commander's own tests (standalone, 2027-01-02, main of that day with the open fixes) 103 of 1,106 tests failed with
that error, and 11 more as a result. One test sets `isTTY` to `true` and back. The error left it at `true` for all later
tests.

## Implementation Plan

`scripts/node-lib/runtime/process.js` declares what js2 lacks of Node's process. Remove the two names there, as a program
without a terminal lacks nothing. `write` stays: Node always has it. Then build `node-files.ts` again.

Rule: js2 declares as missing only what Node has in the same situation.

### Acceptance criteria

- `tests/issue-11053-outputs-without-terminal.test.ts`: the same answers as Node where the output is a pipe.
- commander's tests no longer fail with `hasColors`.

### Code quality

- Two names fewer, no new code.

## Result

Both methods are gone from the two outputs. Node's own files that js2 ships ask for them before a call. A WASI command
has Node's stream there and never had them.

commander's own tests (standalone, 2027-01-02): 1,065 of 1,106 pass, 957 before.
Of the other 41, 34 start a second process, which a standalone program can't, and one does not fit the test setup.

## Left open

Six tests need `process.stdout.write`, which a program without a system still lacks (#9827). Its printing operation
(`src/ir/program/dynamic-console-line.ts`) takes whole lines only. A `write` needs one for text without a line end, or the
end of the output is lost.
