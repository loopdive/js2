---
id: 9294
title: "Development builds put programs with Node's modules on one compiled library"
status: in-progress
# 2026-12-25: one line, `moduleBindings` beside its siblings; to be trimmed before the pull request.
loc-budget-allow:
  - src/backend/wasmgc/program/native-realm.ts
assignee: ttraenkler/claude-node-path
created: 2026-12-25
updated: 2026-12-25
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
depends_on: [9263, 9468]
related: [8635, 9188, 9227, 9366]
---

# #9294 — a program that imports a module of Node compiles Node's library every time

## Problem

`import { Buffer } from "node:buffer"` joins thousands of lines of Node's own library to the program (#9227, #9468), and each
build compiles them again: 70 to 100 s. A development build with a cache directory already puts programs that print objects on one
compiled library (#9263).

Such a program also gets a wrong time (main 552b9ba5a3): `console.log([new Date().getFullYear()])` prints `[ 1970 ]` with
`--cache-dir`. A library is finished Wasm without imports, so it cannot ask the host for the time or to be entered again.

## Implementation Plan

| Part | Where |
|---|---|
| Every shipped module as one realm library, whose own global loads a module. The console, the timers and the text encoders come with it, because a program can be on one library only | `src/ir-option/whole-node-library.ts` |
| The one place that chooses a library for a program, for printing (#9263) and for Node's modules | `src/ir-option/on-compiled-library.ts`, before `on-compiled-console.ts` |
| The program's file with Node's library becomes one line that reads that global | `LOAD_FROM_LIBRARY` |
| A program whose own text asks for the time or waits is compiled as ever, with a warning | `asksHost` in the same file |
| A compiled library can hold others, whose texts then do not join the program | `demandedLibraries` in `src/compiler/realm-library-supply.ts` |
| A library is not the whole program, so the proof that takes it for one (`object-flow`) does not run on it | `provenTypes` with `isLibrary` |

**The module as an object.** `import * as path` did not fit: a program that makes a module namespace object needs another
`ownDescriptor` in the realm, and that was decided by the program's own uses. It is now a requirement of the realm beside its
siblings (`moduleBindings` next to `forInKeys`), read from the described features, of which a library has all.

Acceptance: the tests below; a program that is not on a library stays byte-identical; one choice of a library, not two.

## Result

2026-12-25, Node 22, 4 cores, other work on the machine; the library holds the 19 modules of #9468:

| | Time | Size |
|---|---|---|
| The library, once for each version of the compiler | 406 to 421 s, 9 GB of memory | 42 MB |
| A program that uses `util`, without and with it | 104 and 8 s | 0.2 and 15 MB |
| `buffer` | 69 and 10 s | 0.2 and 15 MB |
| `stream` with `pipeline` and `for await` | 16 s with it | 15 MB |
| `url`, `querystring`, `string_decoder`, `punycode` | 10 s with it | 15 MB |

These four programs print what they print without the library or in Node; `inspect` of an error without a stack prints `[Error: boom]`
in both builds.

`tests/issue-9294-program-on-node-library.test.ts` uses a library of `path` alone, which compiles in 80 s: named and default
imports beside printed objects and global functions, the namespace as an object, a global of js2's own, a type-only import, which
asks for no library, and the command line. `tests/issue-9263-compiled-console.test.ts` has the time.

Not covered:

- The first program after an update of the compiler waits for the library, and needs 9 GB for it.
- A program on the library carries all of it. `onlyReached` (#9366) would need a proof about the names that Node's own library puts
  together.
- Programs that ask for the time or wait. A library could keep its first functions free for the host's.

## State when this was paused (2026-12-25)

New pull requests are paused, so this is a branch without one. It works as described above, on top of PR 9316. Before a pull request:

1. #9595 (branch `claude/library-asks-host`) lands first. Then `asksHost`, `givesTime` and `asksHostAt` in
   `src/ir-option/on-compiled-library.ts` go away. They look for words, so they miss `new Date(...a)`, `globalThis["Date"]`,
   `d.constructor` and waits inside a module of Node (`debounce`, `throttle`), and reject programs that only use such a word.
2. Findings of the review with fresh context: a WASI command gets no library (solved in #9595); `fittingLibrary` belongs inside the
   `try`; an exception serves as a branch; the filter of the sources repeats `ownSources` of `javascript-program.ts`; a comment
   in `src/ir/functions/proven-types.ts` is unclear; no warning where the build on the library fails; the realm shows names of
   the library on the global object; tests for the date forms above, a wait inside a module, and an exported function called later.
3. The library is compiled again with `hostServices`. `--max-semi-space-size=128` makes that about 30 % faster, with less memory.
