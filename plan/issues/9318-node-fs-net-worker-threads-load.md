---
id: 9318
title: "require('fs'), require('net'), require('worker_threads') and require('child_process') load on js2's bindings"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
goal: npm-library-support
parent: 9038
depends_on: [9227]
related: [8549, 8802, 9319]
---

# #9318: Node's `fs`, `net`, `worker_threads` and `child_process` load

## Problem

Each of Node's own test files loads `test/common/index.js`, and that file loads `fs`, `net`, `worker_threads` and
`child_process` first. js2 had none of the bindings under them, so all 138 files in the scope of the sample (150 files,
seed 8549) were refused before they ran.

## Implementation Plan

- **Bindings only** (`scripts/node-lib/runtime/bindings/`), nothing of `lib/` is written again: `fs`, `fs_dir`,
  `fs_event_wrap`, `uv`, `blob`, `permission`, `tcp_wrap`, `pipe_wrap`, `udp_wrap`, `tty_wrap`, `stream_wrap`, `cares_wrap`,
  `block_list`, `worker`, `locks`, `process_wrap`, `spawn_sync`; more names in `messaging`, `options`, `performance`,
  `symbols` and `util`.
- **`fs`** (replaced by #9405) is the file system of a program without a system: an empty root that nothing can be written to. Each operation
  ends with the error of Node's C++ for that (`ENOENT`, `EROFS`, `EBADF`), thrown, given to the callback or as a promise.
  Operations on descriptors 0 to 2 throw by name. A binding over WASI replaces it (step 5 of #9038).
- **Sockets, processes, threads, terminals**: constants, and classes that throw by name when a program makes one.
- **`src/node-library/`**: the cut lost `const X = require('x')` where only `const { a } = X` takes from it
  (`outline.ts`). `NOT_BESIDE` names each file that asks more than js2's short `internal/url` has. A module behind a getter
  of `fs` joins the program that names the getter, as the ones of `defineLazyProperties` do.

Acceptance: the four modules load; `fs` answers what Node answers for a path that is not there, in all three styles;
no other program changes; one helper gives every operation its outcome.

## Result

- All four modules load in js2, and with them the unmodified `test/common/index.js` (measured with the runner of #8549,
  see #9319). Of the 138 tests in scope, 52 now have every module that they load; before, none had.
- `tests/issue-9405-node-files-connections-http.test.ts` compares the outcomes of `fs` with those of the Node that runs it.
- Not there: a file system that can be written to (tests with `test/common/tmpdir.js`), sockets, other processes.
