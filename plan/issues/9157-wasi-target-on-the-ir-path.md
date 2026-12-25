---
id: 9157
title: "IR path: --target wasi, with main, both streams and node's exit status"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: n/a
goal: platform
related: [8917, 8920, 8980, 9177, 9181]
origin: "Project lead, 2026-12-25: WASI, timers and Node's modules have to work on the IR path"
---

# #9157 — IR path: `--target wasi`, with `main`, both streams and node's exit status

## Problem

#8920 made a Prepared program a WASI command, but only the test entry could ask for one.
`compile(source, { target: "wasi", ir: true })` refused, and since #9177 the default sent
every WASI program to the direct path. Against node, run on Wasmtime, the Prepared command
also differed:

- an exported `main` did not run;
- `console.error` wrote to stdout;
- an uncaught error ended as a WebAssembly exception without its text and with Wasmtime's
  own status;
- an error in a timer callback and an unhandled rejection were ignored;
- a top-level `await` that never settles ended with status 1, not 13;
- a module with a top-level `await` and no function to export was refused, since the value
  bridge imports it.

## Implementation Plan

| Concern | Where |
|---|---|
| The option and the lacks | `src/ir-option/`: `compile.ts`, `command-main.ts`, `host-needs.ts`, `options.ts` |
| What a program asks its host beyond the time | contracts `HOST_FLUSH`, `HOST_EXIT` (`src/shared/contracts/host-io.ts`), rows `native-realm-io.ts`; a closed program answers them itself with nothing |
| A line on one of the two streams | `src/ir/program/dynamic-console-line.ts`, for the console's methods and the warning |
| Failures the program's own code does not see | `src/ir/program/dynamic-command-failures.ts`, over the agent's one record (`dynamic-agent-head.ts`, taken out of `dynamic-agent-waiters.ts`) |
| The report of an uncaught value | `src/runtime/platform/wasi/thrown-report.ts`, `command-module.ts` |

Rejections: a promise that is rejected without a reaction joins a list; a later reaction of a
rejected promise joins that promise's own (then empty) list of reactions. Once the jobs have
run, the first promise of the list without a reaction throws its reason out of the start-up,
which reports it like any uncaught error. Timers are promises of `Atomics.waitAsync`, so an
error in a callback takes the same way. Only commands hold this code: any other program's
unhandled rejection stays the host's concern, as test262 needs.

Acceptance:

- the programs of `tests/issue-9157-wasi-on-the-ir-path.test.ts` write and end as in node 25;
- a program that is no command compiles to the same bytes
  (`scripts/prepared-byte-identity.mts`), but for the wider console methods;
- code quality: the streams, the failures and the agent's record are one module each, with no
  copy of the list walk or of the console's line.

## Left out

- `process`, `node:fs`, `queueMicrotask` and `performance` go to the direct path by default.
- A command that throws a text or a number prints `Uncaught exception` where the program
  holds no reader for thrown values; the status is right.
- An awaiting module with exported functions goes to the direct path.

## Result

- `compile(source, { target: "wasi" })` and `--target wasi` use the IR path. `tests/issue-9157-wasi-on-the-ir-path.test.ts`
  compares streams and status of 18 programs with what node 25 gives; the same programs ran on Wasmtime 52.
- Of the 805 programs of `scripts/prepared-byte-identity.mts`, 2 changed, both with target `wasi` (2026-12-25, against the
  head of PR 8957).
- Review with fresh context, about 95 programs against node: a module's timers still ran after the error that ends the
  command, exports trapped before `_start`, a `main` with parameters was refused, a throwing getter escaped the report, and
  an empty name printed a colon. All fixed, the first with tests of its own.
