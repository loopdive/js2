---
id: 11120
title: "The caught error of an imported module no longer ends the program"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: dynamic import, top-level await
goal: standalone-mode
sprint: 79
related: [9209, 9157, 11087]
assignee: "ttraenkler/claude-test262"
---

# The caught error of an imported module no longer ends the program

## Problem

A command catches the error of `await import("./main.mjs")`, does its work, and then ends with that error and status 1.
It happens where a module between the two fails only because one that it imports did, and nobody asks for its own
promise. Test262's `language/expressions/dynamic-import/import-fulfilled-member-of-errored-cycle.js` is such a program.
It was the only failure of js2's linear and native targets in two of the three parts of the full run of runtimes.js.org
(2027-01-02, js2 64608bfa07).

Each module of a graph that awaits has a promise of its evaluation (#9209). The specification has one only for the module
that `import()` or the host asks for. Since commands end at the first rejection that nobody handles (#9157), the extra ones
count as such.

## Implementation Plan

`settle` in `src/ir/modules/async-module-evaluation.ts` is the one place that completes an evaluation, and the only user of
`IR_DYN_PROMISE_REJECT`. For a module that is not the entry it calls the new sibling `IR_DYN_PROMISE_REJECT_HANDLED`,
which rejects a promise whose [[PromiseIsHandled]] is true: `settlePromise` then neither reports the rejection to the
watcher of Node's library nor notes it in the command's list. The entry's promise is the host's, and its failure still ends
the program. `AsyncModule` says whether it is the entry. An `import()` that nobody handles still ends the program, as its
own promise is another one.

Two small simplifications in the touched files pay for the new lines: `deferredModule` has the shape of its sibling
`evaluatedModule`, and the marks of `settlement` stand in one line.

## Acceptance criteria

- The program above ends with status 0, and the same one without the `catch` with the error and status 1.
- The same holds for a program with Node's library, whose watcher hears of no unhandled rejection.
- A failing import of the entry still ends the program with its error.
- No second place that settles an evaluation, and one algorithm for both ways to reject.

## Result

`tests/issue-11120-errors-of-imported-modules.test.ts`: the first case fails on main (stderr and status), all pass now.
Checked also as a native program with the modules of the test262 test: exit status 1 before, 0 now. The tests of #9209 and
#9327 pass unchanged.
