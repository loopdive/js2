---
id: 10026
title: "The scheduled root suite no longer builds scripts of the removed compiler"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ci, testing
language_feature: compiler-internals
goal: ir-full-coverage
parent: 8896
depends_on: [8896]
assignee: "ttraenkler/claude-legacy-removal"
origin: "Left out of the pull request of #8896, because a change of these files starts the whole root suite on every push"
---

# #10026: The scheduled root suite after the removal

## Problem

`issue-tests.yml` runs all root tests every six hours. Its preparation builds `scripts/runtime-bundle-entry.ts` and
`scripts/build-runtime-eval-provider.mjs`. #8896 removed both, so every scheduled run stops there.

The pull request of #8896 could not carry the fix: a change of this workflow or of its two scripts runs the whole suite
(12 parts, about 4 hours), and the queue bot waits for it.

## Implementation Plan

- `.github/workflows/issue-tests.yml`: the two build steps go, and the setting that named the interpreter for `eval`.
- `scripts/known-failures-gate.mjs`: red files are annotations, which the API hands out without a log or an artifact. The
  exclusion of a test that is gone goes. `scripts/issue-tests-gate.mjs`: its comment names the entry points that exist.
- Root tests that could not finish or were wrong in that run:
  - `issue-5194-es2015-typedarray-set-r2` ran 50 test262 files that CI's test262 job runs anyway. Its own programs stay.
  - `real-world-node-deno`: compiling Node's own `crypto` needs 2.5 GB, more than a test process has. Programs that
    read `process`, `Buffer` or `Deno` are refused by name, and compile with `ir: true`; the file now checks both.
  - `issue-7025-standalone-react-harness`: says what `document` does today without a page.
  - Five files expected a type error to stop a compile; since #9870 that needs `checkTypes`:
    `typescript-diagnostic-failures`, `js-default-inferred-param-ts2345`, `issue-2616`, `issue-6794-cli`, `issue-9504-python-import`. The
    last one joins `tests/guard-suite.json`, so that the queue runs it.
  - Tests that described the older compiler, now compared with Node: `issue-1445`, `issue-1472`, `issue-1769`,
    `issue-1929`, `issue-2001-s1-hole-literal`, `issue-2863-standalone-groupby` and
    `issue-1472-standalone-regexp-legacy-static`. They read raw Wasm exports, asked for host imports, or expected wrong
    answers: a null prototype for `{}`, `[1, , 3].indexOf(undefined) === 1`, no error for a cycle of prototypes, and a
    class that extends a `const` before its declaration.

Acceptance: the workflow's run on this pull request gets past its preparation in all 12 parts, and the tests of the two
scripts pass (`tests/issue-7014.test.ts`, `tests/issue-7014-integrity.test.ts`,
`tests/issue-7860-known-failures-incomplete-shard.test.ts`, `tests/issue-7901-root-shard-balance.test.ts`).

## Left for later

- Without a page, `document.implementation` throws a TypeError where Node throws a ReferenceError.
- `typedArray.set("678")` is a named error.
- Compiling `node:crypto` takes 78 s and 2.5 GB, the experimental bytecode VM (`tests/ir-bytecode-wasmgc-vm.test.ts`) 49 s, a
  program that makes a `Response` 87 s.
