---
id: 9816
title: "A program made for Node has the globals Buffer and process, and one environment in all its files"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
goal: npm-library-support
sprint: current
related: [9468, 8815, 6663, 7013]
---

# #9816 — `Buffer`, `process` and `process.env` of a program made for Node

## Problem

Since PR 9434 js2 ships Node's own library, and a WASI command that reads the globals `Buffer` or `process` holds them. A
program compiled with `platform: "node"` could import both, but its globals were unknown names. Packages read them as
globals. Their own tests failed with it (measured 2026-12-26 on main 421c1e7466 plus this change, before → after):

| Package | before | after |
| --- | --- | --- |
| cookie | 63736 of 63740 | 63740 of 63740 |
| typescript | 9 of 14 | 14 of 14 |
| prettier, the two files that read `process` | 0 of 22 | 22 of 22 |

A second fault showed in prettier. The names a project reads of `process.env` were replaced by `undefined` while its files
were read, each file for itself. A test that stores `process.env.PRETTIER_TARGET` in one file did not reach the reads in
another. A WASI command had the worse form: every `process.env.NAME` of a project was `undefined`, whatever the
environment outside said.

## Implementation Plan

- `src/node-library/shipped-modules.ts`: `hasNodeGlobals` says which programs have Node's globals, commands and those made
  for Node. `nodeImports` and `withNodeModules` ask it.
- `src/cjs-standalone-env-fold.ts`: the fold knows whether names without a `define` are `"absent"` or `"unknown"`.
  `mayChangeEnvironment` says whether a file stores into the environment or hands it on.
- `src/resolve/cjs-loader-graph.ts`: a command's environment is unknown. For a program made for Node it is absent, until a
  file of the graph may change it; then the graph is built once more with an unknown one.
- `NODE_ENV` is still settled when the program is compiled, in every file, as a bundler does. Else a program holds the
  development and the production build of each package. `define` names another value.
- The suites of cookie and prettier compile for Node, as those of jest, typescript and lodash do.

Quality: the condition's evaluation leaves the fold as a function of its own, and the positional flags of
`resolveCjsLoaderGraph` become named ones.

Acceptance criteria: `tests/issue-9816-node-globals.test.ts` and the three packages above; a program for another host stays
as it was.

## Review

A review with fresh context found that only the file which selects a build had `NODE_ENV` settled: React's development
build then saw the real `production` in a command and exported nothing. The name is now settled in every file. Changes
through `node:process`, `globalThis.process` and `delete (…)` count too, and a command's graph is not built twice.

## Left open

- `platform: "node"` has no `console`, `URL` or `setTimeout` as globals: its types leave them out. That was so before.
- `process.stdout` has no events outside a command (four tests of jest).
