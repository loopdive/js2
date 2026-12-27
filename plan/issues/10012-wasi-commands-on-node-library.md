---
id: 10012
title: "WASI commands are put on a compiled library with Node's modules too"
status: done
completed: 2026-12-27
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
| Whether a command is on the library is decided before its modules are joined, because then all of them come from Node's library, also those that js2 has a small version of | `joinNodeModules`, option `compiledLibrary` |
| What a compile on Node's library has, for both hosts | `onNode` in `src/ir-option/on-stored-image.ts` |

A program that does not fit is compiled as before, with a warning (#9294): its modules are joined anew without the library,
because the whole ones it was given for the library would double its size and its compile time.

Quality: the command module stays the one description of a command, with the calls it imports as its only new parameter; no
second way to put a program on a library. A command that is on no library, and every other program, stays byte-identical.

Acceptance: programs with `node:fs`, `node:http`, `node:zlib` and `node:process` print on the library what they print in Node.

## Result

2026-12-27, Node 22, a 4-core cloud container. The library of all modules compiled in 407 s with 11.1 GB of memory on main
`106191a692d`, and in 338 s with 8.1 GB on `327d85e840b`; it has 63.2 MB, about 3.3 MB as shipped (Brotli). Compile times of one program, two at once:

| A command with | without the library | on it |
|---|---|---|
| a small server (`http`) | 72 s, 4.0 MB | 13 s, 23.4 MB |
| `fs`, `path`, `process`, timers | 191 s | 7 s |
| `fs/promises` and streams | 217 s | 7 s |
| `zlib` | 221 s, 13.2 MB | 9 s, 23.3 MB |
| `http` with an agent and pipes | 215 s | 7 s |

On this library the programs of the tests of #9511 (`fs`), #9533 (timers, `os`, `async_hooks`), #9576 (`net`, `http`), #9626
(`process`), #9689 (`crypto`), #9696 (`tty`) and #9701 (`zlib`) print what they print in Node 25. The 805 proving programs and ten commands
without the library keep their bytes. `tests/issue-10012-wasi-commands-on-node-library.test.ts` uses a library of `path` and
`process` without its streams, because `fs` is behind those and compiles for minutes.

The full `http` now says of a client from outside that it is `127.0.0.1`, as js2's lean one does: it said `undefined`, and WASI
does not tell.

`Math.random` gave the same numbers in every run of a command, also off the library: the command looked for the generator's
state by a name that the IR path does not use. It starts from the host's entropy again, so commands with `Math.random` change
their bytes.

Not covered:

- A program of `node:test` with the word `timers` in it: `mock.timers` writes `globalThis.Date`, which a compiled realm refuses (#8551).
- A program that also needs `Intl` (`toLocaleString("en-US")`) is compiled as before after a first try, with a warning, until the library holds that.
- A server that would get js2's lean `http` gets Node's here, and with it an error of Node 24.24 itself: after a text whose bytes
  reach the high-water mark and whose characters do not, `drain` never comes if the client reads slowly. Node 22 and 25 do not
  have it.
- `hideTime`, `freezeBuiltIns`, `guardKeys`, `sourceMap`, `webgpu` and `jsStringBuiltins` get no library (#9294).
- A program on the library carries all of it and imports every call of WASI that a command can make (#9366).

Joined with #9858 (`Intl`), #9862 (`libraryLink`) and #10064 (`node:vm`) on 2026-12-27: the library is made without a second copy of
the console, timers and web classes (381 s, 6.2 GB of memory at most, 61.8 MB). A command that imports `node:vm` is on no library,
because the realm of one cannot be made twice, nor is one with `libraryLink: "dynamic"` or `"whole-program"`.
