---
id: 9084
title: "Node's own `os` over two bindings"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: tooling
language_feature: node-builtins
goal: node-compatibility
sprint: current
parent: 9038
related: [8802, 9079]
---

# #9084 — `require("os")`

## Problem

`os` stands in 145 files of the packages this repository installs (#9038). Its text loads only with the bindings `os` and
`credentials`, which js2 did not have, so a program that wanted `os.EOL` was not built.

## Implementation Plan

- `runtime/bindings/os.js`: what follows from `process.platform` and `process.arch` is answered (`type`, `machine`,
  `endianness`). `os` asks for the version and the release of the system when it loads; both are empty strings.
  One processor is available, and the list of processors is empty, as Node has it on a system that does not describe
  them. `hostname`, `totalmem`, `userInfo` and the like throw by name when they are called.
- `runtime/bindings/credentials.js`: the environment of a js2 program is empty, so `os.tmpdir()` is `/tmp`.

## Acceptance criteria

- `os.type()`, `platform()`, `arch()`, `machine()`, `endianness()`, `EOL`, `tmpdir()`, `devNull` and `constants` are Node's on
  Linux x64; `os.hostname()` throws with the name of what is missing.
- `tests/issue-8802-node-lib-modules.test.ts` checks the answers and the names of what is missing.
- Quality: two files of constants beside their siblings; no file of Node is replaced.
