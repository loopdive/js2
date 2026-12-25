---
id: 9079
title: "Node's warnings and the listeners of `process` in Node's own modules"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: tooling
language_feature: node-builtins
goal: node-compatibility
sprint: current
parent: 9038
related: [8549, 8802, 9040]
---

# #9079 — `process.emitWarning`, `process.on` and `process.nextTick`

## Problem

A function that `util.deprecate` made, one listener too many on an `EventEmitter`, `assert.fail(a, b)` and
`new Buffer()` warn through `process.emitWarning`. js2's `process` threw "js2 does not provide process.emitWarning"
there, so a program that only uses an old function stopped. Eight of Node's own test files of `events`, `util` and
`assert` need it (2026-12-24, the files run in Node over js2's bindings).

## Implementation Plan

- `runtime/process.js`: `emitWarning` calls Node's own `internal/process/warning`, unmodified. `process` becomes an
  `EventEmitter` at its first listener or event, with Node's handler of warnings. Node does both before a program
  starts; here a program that has no listener does not pay for `events`.
- `runtime/lib/internal/process/task_queues.js` in place of Node's: `nextTick` over the queue of promises. **Known
  difference:** the callback runs after the reactions due by then, where Node runs it before them.
- `runtime/lib/internal/console/global.js` in place of Node's: `error` is js2's own `console.error`.
- `program.mts`: a program with a public module that warns, or with `util`, holds those files. `path` alone does not
  grow.

## Acceptance criteria

- A deprecated function and a listener too many print what Node prints, but for the process id: js2 has none and
  writes 0.
- `tests/issue-8802-node-lib-modules.test.ts` covers the emitter, the order and the output.
- Quality: no text of Node is written again; the new parts are bindings and two stand-ins of a few lines.

`tests/issue-8549-node-tests-runner.test.ts` hung on main `3c14229844` (its
`beforeAll` ran out of 300 s without using the CPU): `loadToolchain`
(`scripts/ir-census/prepared-toolchain.mts`) loaded four modules at once, and
under Vitest two of them waited for each other in a cycle of imports. It loads
them one after another now; the four together take 54 s there.
