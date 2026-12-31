---
id: 9636
title: "Node's `node:test` in a WASI command"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9626]
related: [8549]
# Written by scripts/build-node-library.mts, a line or a few for each file of Node.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9636: `node:test` in a WASI command

## Problem

Programs that test themselves with `node:test` did not compile. Node's runner loads its two module loaders and `vm`, for
mocks of modules and files of snapshots.

## Implementation Plan

- Node's own runner, as it is. Stand-ins for `internal/modules/{cjs,esm}/loader`: js2 resolves modules when it compiles,
  so each use of them throws with its name.
- `library-file.ts` (`SETTLED`): `run` and `vm` load at their first use, where they say what is missing; the reporter is
  Node's first choice, `spec`.
- Every option of the runner has its default in `bindings/options.js`.
- A program with `node:test` has Node's `process` (#9626), whose events and streams the runner uses.

Quality goal: no code of js2's own for tests, only answers to what Node's files ask.

Acceptance: a test program with passing, failing, skipped, nested and mocked tests reports in a command what it reports in
Node, and ends with the same exit code.

## Result

As planned. Only durations and places of calls differ: `getCallerLocation` answers nothing, as js2 does not keep them, and
Node's `inspect` puts an error without places in brackets.

- **The list of failed tests** at the end was missing: Node splits a text with `Reflect.construct(RegExp, arguments)`, which
  the compiler refused at run time. RegExp is now a target that is its own newTarget (`dynamic-builtin-construction.ts`);
  with another newTarget it stays refused.
- **Node's own tests** that ask for `node:test` counted as missing a module: `builtinModules` lists it only with its scheme
  (`scripts/node-tests/graph.mts`).

## Left open

- `run()`, `mock.module()` and files of snapshots throw with the name of what is missing.
- Reporters other than `spec` need an option or an environment that a command does not have.
- Such a program holds 37,000 lines of Node's library.
