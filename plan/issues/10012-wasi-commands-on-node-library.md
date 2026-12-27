---
id: 10012
title: "WASI commands are put on a compiled library with Node's modules too"
status: in-progress
assignee: ttraenkler/claude-node-path
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: node-builtins
goal: node-compatibility
sprint: current
parent: 9038
depends_on: [9294]
related: [8635, 9263, 9595, 10020]
loc-budget-allow:
  # 2026-12-27: generated from Node's files and js2's part of them, two lines more.
  - src/node-library/generated/node-files.ts
  # 2026-12-27: +1, whom the programs of a library ask is computed from the environment.
  - src/compiler.ts
---

# A command that imports `node:fs` or `node:http` compiles Node's library every time

## Problem

A program without a system is put on a compiled library with Node's modules (#9294) and builds in about ten seconds. A WASI
command is not, and `node:fs`, `node:http`, `node:net` and `node:process` exist only there. Such a build compiles the parts of
Node's library that it uses each time: 1.2 minutes for a small server, 2.5 to 3.7 minutes for files, compression and the full
`http`.

## Implementation Plan

A library is finished before its programs are known, and a program's calls of the system are imports, which move the index of
every function. #9595 solved this for the time: the first functions of the library are slots, and a program on it imports the
host's functions in their place. The same holds for the calls of WASI.

| Part | Where |
|---|---|
| The slots: all calls of WASI that a command can make. The library is connected to them when it is made; a program on it only adds what it has itself (`_start`, the memory, the report of an exception) | `withCommandSlots`, `onCommandSlots` in `src/runtime/platform/wasi/command-module.ts` |
| Filling the slots is one function for both hosts | `fillSlots` in `src/runtime/platform/host-functions.ts`, taken from `embedder/host-services.ts` |
| Whom a library's programs ask is one value (`none`, `embedder`, `system`) instead of a flag, checked when a program is put on it | `LibraryHost` in `src/compiler/program-library.ts` |
| Every module of Node, and `process`, which each program sets up only if it uses it | `nodeCommandImageText` in `src/compiler/node-image-text.ts` |
| Whether a command is on the library is decided before its modules are joined, because then all of them come from Node's library, also those that js2 has a small version of | `joinNodeModules`, option `hasCompiledLibrary` |
| The one compile on Node's library, for both hosts | `compileOnNode` in `src/ir-option/on-stored-image.ts` |

A program that does not fit is compiled as before, with a warning (#9294).

Quality: the command module stays the one description of a command, with the calls it imports as its only new parameter; no
second way to put a program on a library. A command that is on no library, and every other program, stays byte-identical.

Acceptance: programs with `node:fs`, `node:http`, `node:zlib` and `node:process` print on the library what they print in Node.
