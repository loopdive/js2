---
id: 9287
title: "process and node:fs for WASI commands on the IR path"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: feature
area: runtime
goal: ir-full-coverage
related: [8920, 9157, 9257]
---

# #9287: process and node:fs for WASI commands on the IR path

## Problem

A WASI command on the IR path (#9157) prints and waits, but it cannot read its input, its arguments or a file, nor choose
its exit status: `process` and `node:fs` are missing (2026-12-25, head of PR 9162). `compile()` refuses such a
program.

## Implementation Plan

The library is JavaScript over the calls of WASI itself, so that nothing but numbers crosses into the backend.

- **Contracts** (`src/shared/contracts/system-calls.ts`): one per call of `wasi_snapshot_preview1` that the library makes, and
  `load` and `store` of one byte of the memory that the host shares. All take and answer numbers. `host-io.ts` gets
  `HOST_STATUS`, and the two calls that end a command.
- **Calls in the library** (`src/ir/realm/bridge-calls.ts`): the calls of the page library become one row of a table next to
  the ending and the system calls, instead of a branch.
- **WASI module** (`src/runtime/platform/wasi/system-calls.ts`): defines the contracts that a program asks, and imports the host's
  function for those alone.
- **Library** (`src/stdlib/system`): shared memory and errors, text coding, streams, files, environment, ending, output, input.
  `build-realm-libraries.mjs` writes it as texts, in parts.
- **Joining** (`src/ir-option/system-program.ts`, `system-library.ts`): finds the members that a command names and joins only
  the parts they need, as `page-program.ts` does for the page. What is not there is named as a lack. Only for WASI commands.

Acceptance:

- `tests/issue-9287-process-and-files-under-wasi.test.ts` passes: arguments, environment, status, streams, files, errors.
- A command that uses neither module keeps its bytes.
- Code quality: a call of WASI is one row in each table; no part of the library is joined that a program does not need.

## Result

Measured 2026-12-25 on the branch:

- 14 programs run under node's WASI in the test, and the same kinds of program on Wasmtime: arguments, environment, status,
  streams, files and node's errors.
- Sizes: `process.exit(3)` 57 KB, one `stdout.write` 315 KB, `readFileSync` 392 KB, `stdin` with a listener 628 KB, of which
  the timers are 247 KB. A program that prints a line stays at 34 KB. The parts, no `Object.assign` in the errors, and no async
  generator for `for await` took off 60 to 320 KB each.
- A review with a fresh context ran about 30 programs against node 25. Fixed: errors about renamed imports and the types of
  node, a silent empty file for data that is neither text nor bytes, the other flags of `open`, the code of a directory
  that is read, memory that programs on linear memory would have lost, and two duplicates.

Limits, in `docs/standalone-io.md`: no `position` in `readSync`, no `pipe`, `nextTick` runs among the promise jobs, and `..`
in a path is taken out before the host sees it. `TextDecoder` came with #9339.

On linear memory (`target: "linear"` with `environment: "wasi"`) the program's objects start behind the 48 KB that the library
shares with the host, in programs that have the library.
