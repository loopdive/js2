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
its exit status: `process` and `node:fs` are missing (2026-12-25, head of PR 9162). `compile()` sends such a program to the
direct path.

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

@@RESULT@@
