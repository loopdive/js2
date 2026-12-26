---
id: 9294
title: "Development builds put programs with Node's modules on one compiled library"
status: done
completed: 2026-12-26
assignee: ttraenkler/claude-node-path
created: 2026-12-25
updated: 2026-12-26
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
depends_on: [9468, 9482, 9580, 9595]
related: [8635, 9188, 9227, 9263, 9366]
---

# A program that imports a module of Node compiles Node's library every time

## Problem

`import { Buffer } from "node:buffer"` joins thousands of lines of Node's own library to the program (#9227, #9468), and each
build compiles them again: one to two minutes. A development build (`-O0` with a cache directory) already puts programs that
print objects on a compiled library (#9263).

## Implementation Plan

| Part | Where |
|---|---|
| Every module that a program without a system can import, compiled as one image (#9482) with the console, the timers and the web classes, because a program is on one library only | `src/compiler/node-image.ts`; `imageWith` in `library-image.ts` makes it and `HOST_IMAGE` |
| The program's file with Node's library becomes two lines that take the loader from a global and delete it. Only a file that runs before the first import of a module of Node can find it | `FILES_ON_IMAGE` |
| The one place that chooses an image for a program, for printing (#9263) and for Node's modules | `src/ir-option/on-stored-image.ts` |
| A program that does not fit is compiled as ever, with a warning: its files are others then, so that compile begins anew | `needsImage` in `src/test262/test262-prepared-entry.ts` |
| Node's modules pick built-ins by a value and read the time unasked, so such a program carries the whole library and asks its host for everything | `actsUnasked` |
| The library is never compiled in a user's build, only read, by a name: its text of 2.1 MB takes 2 s to make | `storedLibrary`, `NODE_LIBRARY`; the text is apart, in `src/compiler/node-image-text.ts` |
| The package holds it | `scripts/build-compiled-libraries.mts` |

What a library lacked for these programs:

- **The module as an object.** `import * as path` needs another `ownDescriptor` in the realm, which was decided by the program's
  own uses. It is a mode of the realm's objects now, beside its siblings (`moduleBindings` in `realm-object-modes.ts`).
- **Random numbers**: a fourth slot of the library (#9595), and a library's text counts as the compiler's own, whose
  `__js2b_random_bits()` is a call of the host (`isCompilerSource`).
  With it web `crypto` goes on the library of the web classes (#9828) too.
- **Calls with 16 arguments**, as `uuid` makes one for its 16 bytes (`WHOLE_RUNTIME_ARITIES`).
- **A wait that only the library begins** (`deprecate`): such a program always exports what wakes it (`waits`).

Quality: one choice of an image, not two; one description of how an image is put together. A program that is on no library stays
byte-identical.

## Result

2026-12-26 on main `64ecbe033b5` with #9595, Node 22, a 4-core cloud container. The library holds 29 modules and compiles in 355 s
with 9.3 GB of memory; it has 55.6 MB, 2.7 MB as shipped (Brotli). Compile times of one program, two or three at once:

| A program with | without the library | on it |
|---|---|---|
| `string_decoder` | 63 s | 14 s |
| `stream` | 138 s | 16 s |
| `zlib` | 154 s | 8 s |
| `os` and `tty` | 72 s | 7 s |
| `perf_hooks` and `timers` | 122 s | 10 s |
| `util.inspect` | 63 s | 7 s |
| `createHash` | 79 s | 9 s |
| the npm package `uuid` 14.0.3 | 98 to 123 s | 16 s |

Such a program has 17 to 18 MB. 22 programs over the modules and over many forms of the language printed what they print in
Node 22. The 805 proving programs keep their bytes.

`tests/issue-9294-program-on-node-library.test.ts` uses a library of `path` alone, because all modules compile too long for a test.

Not covered:

- WASI commands (`fs`, `http`, `net`), pages, linear memory, `freezeBuiltIns`, `guardKeys` and `hideTime` get no library (#9263),
  and since this change nor do `jsStringBuiltins` and `sourceMap`, which a library silently broke or dropped, also the console's.
- A program whose first file is a script: what its host calls to wake it is an export, which would make it a module.
- `globalThis["str" + "ucturedClone"]` finds more on the library than off it, where only named globals join the program.
- A program that needs `Intl` or `Iterator.zip` too is compiled twice, with 10 % more time.
- A program on the library carries all of it that a value can lead to. To leave out more (#9366) needs a proof about the names that
  Node's own library puts together.
- Its host must give it a clock, a wake-up and random numbers, also where the program's own text asks for none.
