---
id: 10564
title: "Keep unused Node modules out of process and util imports"
status: done
assignee: ttraenkler/codex-node-library-reachability
created: 2026-12-30
updated: 2026-12-30
completed: 2026-12-30
priority: high
horizon: s
feasibility: high
task_type: bugfix
area: compiler
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9439, 9827]
---

# Named expressions and Node library selection

## Implementation Plan

The process constructor now has the name `process`. Its local name made
the module analysis request every process member, including events and
warnings, for programs that only read a property.

In the Node library outliner, separate the name of a function or class
expression from the references inside it. Keep the existing member analysis
for actual reads. A reader of `process.platform` should need no events
implementation. Programs using listeners must still work.

Move the two implicit calls from the synthetic loader in `ownPart` to
`Cutter.enter`. Each initializer belongs to the module that the loader
has just loaded. Counting those calls as unconditional imports retained
URL and debug logging code even when no caller used the module.

Refresh the homepage and HTML report from the two runs. Keep the
short notice, link each test to the measured revision and count the
explicit Windows skip separately.

## Verification

Five tests failed across the 36 Node suites before the fix. With the
same inputs to `libraryText`, reading `process.argv` and `process.platform`
now takes 22,403 bytes instead of 206,991. Reading `util.types` takes
30,149 bytes instead of 278,316. Both `process.on` and
`process.emitWarning` still bring in events.

On 30 December, all 691 unit tests in the same 36 suites passed at
`712d60ae7d`. All 15 applicable upstream path files passed at the
Node.js v24.24.0 pin. One file explicitly skipped on Linux. All 52
rows were checked against the logs. The seven Blob tests also passed
and are outside the 36-suite total.

## Regression tests

- `tests/issue-9439-node-util-import.test.ts` checks name collisions,
  actual member reads and full module use.
- `tests/issue-9827-process-output-events.test.ts` checks both sides of
  event listener selection and execution.
- `tests/issue-8802-node-lib-modules.test.ts` exercises debug log initialization.
- `tests/issue-10363-node-buffer-blob.test.ts` checks object URL methods and revocation.
- `tests/issue-10302-node-compatibility.test.ts` checks the report totals and notice.
- `tests/issue-10332-node-path-platform.test.ts` checks platform skips.
