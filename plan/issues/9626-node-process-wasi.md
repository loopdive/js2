---
id: 9626
title: "Node's `process` in a WASI command: events, end, streams and clock"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9511, 9533, 9576]
related: [9287, 9405]
# Written by scripts/build-node-library.mts, a line or a few for each file of Node.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9626: Node's `process` in a WASI command

## Problem

A WASI command has a small `process` of js2's own (#9287): arguments, environment, exit code and three streams with a few
members. `process.on("exit", …)`, `process.hrtime()` or `process.stdout.end()` did not compile. Node's test runner, most
command line tools and Node's own tests need them.

## Implementation Plan

- **Two versions, one choice.** The small `process` stays where it is enough: it costs 1 s and 0.7 MB, Node's streams cost
  minutes. `src/node-library/provided-modules.ts` decides from the text of the program, also for what it asks of
  `process.stdout`. One file that asks for more gives Node's to all.
- **The global counts as an import.** `module-files.ts` treats a file that reads the global `process` as one that imports
  it, by a line at its end, so that places of errors stay.
- **What a command adds to Node's `process`** are parts of `scripts/node-lib/runtime/wasi/process/`, chosen by
  `command-process.ts`:
  - `environment.js`: `argv` and `env`;
  - `ending.js`: `beforeExit`, `exit`, `process.exit` and errors that nothing caught, through the existing `entry.js`;
  - `streams.js` with `output.js` and `input.js`: the streams as Node makes them for files.
- **Such a command has Node's timers** in place of js2's own, as Node's own tests have them: each callback is then an entry into
  the program, so that the queues, the errors and the end come as in Node. A file that calls a global timer imports the
  library first.
- `global-reads.ts` tells the global `process` from a variable of that name.

Quality goal: no second copy of the logic for the end of a program (`entry.js` serves CommonJS programs and commands), and no
part for streams in a program that reads none.

Acceptance: a program prints as a WASI command what it prints in Node, with the same exit code and standard error.

## Result

- `process.on("exit" | "beforeExit" | "uncaughtException")`, `process.exit` in any callback, `hrtime`, `uptime`, and
  `stdin`, `stdout` and `stderr` as streams of Node.
- `hostTexts` (`src/stdlib/system/environment.ts`) asked Node's WASI host for the texts of an empty environment, which that host
  answers with an error: `process.env` threw there.

- The cut of Node's files dropped `Stream._isUint8Array` and its like, which `stream.js` gives to an object that another file
  makes: writing bytes to a stream of Node threw, also without `process`. `outline.ts` keeps such members.

- **A rejection that a listener of `unhandledRejection` took** ended the command all the same: js2 ends a command itself
  for a rejection nobody reacted to. Where `entry.js` runs the program, it is the one that judges (`task_queue.js`).

## Left open

- An error at the top of an ES module, outside any callback, ends the program without `uncaughtException` and `exit`; an
  `await` there that never settles ends it with 0 and not 13.
- `process.stdout.isTTY` is always `undefined`, as for a file.
- `process.platform` is `"wasi"` in the small version and `"linux"` in Node's, whose files know no `"wasi"`.
- Named and throwing: `memoryUsage`, `cpuUsage`, `kill`, `title`, `execPath`, `ppid`, `getBuiltinModule`, `report` and the versions of
  what js2 does not hold.
- `globalThis.process` and `import("node:process")` are not seen.
- A program that only listens for `exit` holds 13,000 lines of Node, one that also writes to `process.stdout` 23,000.
