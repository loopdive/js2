---
id: 9696
title: "Node's own `tty`, for the packages that ask whether they write to a terminal"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: xs
feasibility: easy
reasoning_effort: medium
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9576]
related: [9689]
---

# #9696: Node's own `tty`

## Problem

`debug` and `supports-color` load `tty` in their first line, and eslint, stylelint and jest load `debug`. js2 did not ship
the module, so all of them stopped there.

## Implementation Plan

- `tty` joins `SHIPPED_MODULES`: Node's `lib/tty.js`, cut to what a program takes. `isatty` alone needs no `net`.
- The binding `tty_wrap`, there for Node's tests already, gets its class `TTY`. No descriptor is a terminal in js2, so
  `isatty` answers `false` and `new ReadStream(fd)` throws `ERR_TTY_INIT_FAILED`, both as Node does for a file.

## Acceptance criteria

- `isatty`, `ReadStream`, `WriteStream` and `getColorDepth` answer in a program what they do in Node for a file.
- `isatty` works in a program without a system too.

## Left open

- A WASI host can say that a descriptor is a character device. js2 does not ask, as `process.stdout.isTTY` does not.
- `new WriteStream(1)` on a pipe works in Node; here it throws as for a file.
