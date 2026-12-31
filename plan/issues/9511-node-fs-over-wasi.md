---
id: 9511
title: "Node's own `fs` in a WASI command, on the files of its host"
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
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9468]
related: [9287, 9405, 9357, 9442]
---

# #9511: Node's `fs` over WASI

## Problem

A WASI command has eight functions of `node:fs`, written for js2 (#9287). A program that names another one is refused.
Node's own `fs` runs on js2 since #9405, on files in memory. Project lead, 2026-12-25: compile Node's modules from Node's
sources, and only where the system is needed put WASI underneath.

## Implementation Plan

- **The seam** is `bindings/fs/files.js`, js2's part below Node's binding `fs`. `runtime/wasi/bindings/fs/files.js` has the
  same operations over WASI, those of open files in `descriptors.js`; what both kinds of files share is `fs/nodes.js`. `wasi-library.ts` chooses the parts for a command; nothing above the seam knows the target,
  but for what a host lacks (`watchers`, `systemType`).
- **One library of the system.** The binding `wasi` is composed of the parts of `src/stdlib/system/` that `process` and the
  eight functions use. What both need of a path (granted directories, errors) moves from `files.ts` to `places.ts`.
- `system-calls.ts`: 14 more calls of `wasi_snapshot_preview1`. A time in nanoseconds and a place in a directory are more than
  a number of JavaScript holds: they lie in the shared memory, and the call gets their address (`i64 at`).
- `src/native/wasi-c.ts`: the same calls for native programs.
- `module-files.ts`: a command keeps its own eight functions and its own `process`; Node's `fs` comes where the program
  takes more, never both.
- `outline.ts` and `module-names.ts`: cut files whose exports have a name of their own (`module.exports = fs = { … }`,
  `const posix = { … }; module.exports = posix`), and the members that `ObjectDefineProperties` and
  `defineLazyProperties` make.
- `library-file.ts`: Node's parser of URLs comes behind `fs` only in a program that has the word `URL`.

- `shipped-modules.ts`: without a system `fs` stays refused, as before. Its files would lie in memory, and what the program
  writes would be gone with it.

Acceptance: a program with 45 calls of `fs`, their errors included, prints on WASI what it prints in Node and leaves the
same files. Quality: no copy of what `src/stdlib/system/` has, no test for the target above the seam.

## Result

Lines of Node's library that a program holds (2026-12-25):

| Program takes            | Before the cuts | Now    |
| ------------------------ | --------------- | ------ |
| `path.join`              | 2,679           | 1,037  |
| `fs.readFileSync`        | 18,600          | 9,699  |
| all of `fs`              | not measured    | 13,751 |

On js2 the program of the test (callbacks included) prints what Node prints; it compiles and runs in
86 s on 4 cores. A small one with `mkdirSync` and `readdirSync` has 7.1 MB before `wasm-opt`. The global `Buffer` is not
there: a program imports it from `node:buffer`.

What is not there: watching files (`ENOSYS`), owners and modes of files (WASI has neither), sockets in the file system.
Node's own WASI host keeps whole seconds of a file's times. Times before 1970 are wrong, and
`rmSync("link/", { recursive: true })` empties the directory without Node's error.

The eight functions of the command itself still take `..` back in the text before a link is followed (`places.ts`), as they did
before; with Node's `fs` the links count.

A review with fresh context compared about 130 programs with Node. It found a crash with a link's target of more than 53 KB, `..`
behind a link that led to the wrong file, `fsync` of a file opened for reading refused, wrong error codes for descriptors opened
for something else, a relative `mkdir` that answered an absolute path, and `readLines` without its module. All are fixed; most are in the test.

A component of WASI 0.3 (#9442) answers none of the 14 new calls yet: `scripts/wasi-p3-component.mjs` refuses such a program with the
name of the call.

Next: `fs/promises` holds 21,000 lines, with `readLines` 36,000 (258 s, 22 MB before `wasm-opt`), because the class
`FileHandle` stays whole and asks for `readline`.
