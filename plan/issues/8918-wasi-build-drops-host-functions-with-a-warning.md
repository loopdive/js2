---
id: 8918
title: "WASI: process.env, readStdin and crypto compile with a warning and crash at run time"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: codegen
language_feature: n/a
goal: platform
related: [1481, 1482, 3337, 8915]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8918 — WASI: process.env, readStdin and crypto compile with a warning and crash at run time

## Problem

These compile with exit status 0 and a one-line warning that names no function
unless `--verbose` is on. The program then stops at the first use, with a bare
Wasm exception or a trap:

| Source | On Wasmtime 52 | WASI call that provides it |
| --- | --- | --- |
| `process.env.X` | exception | `environ_get` |
| `process.argv` | exception, no warning at all (#3337) | `args_get` |
| `readStdin()`, documented in `docs/standalone-io.md` | exception | `fd_read` |
| `crypto.getRandomValues(b)` | null dereference | `random_get` |
| `crypto.randomUUID()` | `unreachable` | `random_get` |
| `structuredClone(o)` | exception, no warning | none needed |
| `new URL(..)`, `new Headers()` | wrong value or exception | none needed |
| `fetch(..)` | TypeError `fetch is not a function` | none in Preview 1 |

The two rows of `crypto` work on the IR path since #9387.

`Math.random`, `Date.now`, `performance.now`, `process.exit`,
`readSync`/`writeSync` on file descriptors and `writeFileSync` work.
Measured 2026-12-24 at `93444e9a1`, with and without `--emulate node`. Release
0.71.0 behaves the same for `process.env`, `process.argv` and `readStdin`.
#1481 and #1482 are `done`, but a compiled command does not get the value.

## Implementation Plan

1. A host function that is dropped from the module is a compile error that names
   the function and the source line. Without a provider the program cannot work.
2. Then add the providers WASI already has: `environ_get`, `args_get` (#3337),
   `random_get` (already used by `Math.random`, #1322), and `readStdin` on the
   `fd_read` path that `readSync` uses.

Acceptance: every row either equals Node on Wasmtime or fails to compile with
the name of the missing function; one registration path for WASI providers.
