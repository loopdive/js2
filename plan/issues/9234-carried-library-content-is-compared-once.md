---
id: 9234
title: "A program on a compiled library checks what the library carries once, by its digest"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 8710, 9188]
---

# What a library carries is compared, and not checked, copied and audited again

A program on a compiled library (#8635) reserves and fills the whole runtime again, and the ledger compares each function and
global with the library by a digest. Behind that comparison it did everything it does for content of its own: it copied the body,
validated each instruction, kept a snapshot to audit later, and walked the body again for undeclared function references. The
library's module carries that content and was checked when it was made.

## Implementation Plan

| Part | Where |
|---|---|
| `HeldResources.settles`: refuses another content, and answers whether the comparison is enough | `src/wasm/physical/module-prefix.ts` |
| The three fills stop after it, and the seal does not walk settled functions | `src/wasm/physical/module-reservations.ts`, `validate-module.ts` |
| The plan of the source closures is made again for comparison only with the self-checks | `requireNativeSourceClosureTypes` in `src/backend/wasmgc/resources/native-source-closures.ts` |

With `JS2WASM_VALIDATE_PREPARED=1`, which the unit tests use, everything is done as before.

**The comparison itself has to stay.** A first version took the runtime's functions unseen, because both sides state the same
complete runtime. That is wrong: some of its functions depend on the program. A program that calls a function with 17 parameters
needs another `native-source-closures:invocation` than the library has, and was no longer refused. The test
`refuses what the library's runtime does not have` found it. The digests cost about 0.4 s of a build.

## Result

Measured 2026-12-25, Node 22, 4 cores, main `4a58c8e4a`, one process, first and third build on a stored library. The modules are
byte-identical to main's.

| Program | main | now |
|---|---|---|
| two lines on a two-function library | 6.7 and 4.3 s | 5.1 and 3.0 s |
| Node's `path`, used by the program | 10.0 and 7.2 s | 8.1 and 5.9 s |

## Acceptance criteria

- [x] Same modules as main, for programs on a library and for ordinary programs
- [x] Without the self-checks another content and a second fill are still refused
      (`tests/issue-8710-module-prefix.test.ts`, `tests/issue-8635-program-on-compiled-library.test.ts`)
- [x] Code quality: one comparison (`settles`) in each of the three fills, one "already filled" check

## What is left

The 28 functions a program instantiates for itself (conversions, iteration, collection constructors) pass through the
optimizer and the backend in each build, although the library has the same ones for its own unit.
