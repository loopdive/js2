---
id: 9346
title: "The npm page measures the packages' own test suites on the IR path, the default since #9177"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: bug
area: tooling, value-bridge
language_feature: n/a
goal: npm-library-support
sprint: current
related: [7013, 8932, 8980, 9177, 9345]
---

# The npm page measures the packages' own suites on the IR path

## Problem

`website/public/npm-compat.html` marks 20 of 24 packages "divergent". The suites behind it were pinned to the old
compiler path when the IR path became the default (#9177), so the page shows what no user gets any more. Measured
2026-12-25 (page data of 00:3xZ against runs on the IR path):

| Package | Old path | IR path |
|---|---|---|
| acorn | 2434 / 3518 | 3495 before this change, 3518 with it (Node 25) |
| uuid | 50 / 75 | 50 / 75, the rest needs the global `crypto` |
| eslint | 131 / 158 | 146 / 158 |
| stylelint | 103 / 108 | 107 / 108 |
| jest | 204 / 356 | 256 / 356 |
| typescript | 6 / 14 | 9 / 14, the rest needs `Buffer` |

The numbers of eslint, stylelint and jest come from a tree with other open pull requests merged in.

## Implementation Plan

| Where | Change |
|---|---|
| `tests/dogfood/upstream-standalone-lane.mjs` | the shared options become `ir: true`, `hostBridge: "off"`, `define` for `process.env.NODE_ENV` |
| `acorn-official-suite.mjs` | acorn through `wrapExports`, as an embedder calls it, instead of raw exports. Values cross by copy, so the program answers what acorn wrote into the caller's arrays and which callbacks it called |
| `eslint-upstream-suite.mjs` | **removed**: its own runner; it uses the shared one |
| `uuid-upstream-suite.mjs` | **removed**: the rewrite of `forEach` into loops, a workaround for the old path |
| `jest-upstream-suite.mjs` | generated files are `.ts`: the shim in them is TypeScript, also where the test is JavaScript |
| `scripts/lib/wasm-exn-render.mjs` | reads the error text of a module of the IR path; a throw at the start of a module was "non-stringifiable" |
| `src/value-bridge-helpers.ts`, `src/runtime/value-bridge.ts` | a RegExp crosses the exports in both directions; it arrived as `{}` |

Not here: react, react-dom, lit and the clocks and timers a suite's host answers (thread of the web packages; the services
are PR 9162 and PR 9116). `getRealSystemTime` in the runner's own fake-timer test stays 0 until then, as on the old path.

## Result

- acorn 3518 of 3518 with Node 25.9. With Node 22 nine expected trees fail, because that Node has no RegExp for their
  patterns (duplicate group names, modifiers).
- A suite's worker gets a heap of 6 GB of its own: the limit of the test runner that starts it was too small.
- Compiling a suite takes longer: the assertion shim alone 5 s on the old path, 55 s on the IR path (#8538 owns that).
