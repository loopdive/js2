---
id: 9056
title: "Compile every file, npm files included, into its own memory inside one Wasm module, and check it"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-module-isolation
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: linker
language_feature: modules
goal: npm-library-support
sprint: current
related: [904, 1046, 1840, 1841, 7354]
---

# #9056 — isolated files

## Problem

js2 merges an app and its npm packages into one memory and one set of built-ins. A tampered file in one package can read
what every other file handles, for example by replacing `Array.prototype.join`. Wasm can separate them inside one
module: memories, tables, globals and functions are named by constant indices, so a check of the code can prove that a
file names only its own. `src/link/` could join modules but shared one memory between them.

## Implementation Plan

- `src/link/`: give each joined module its own memories, tables, globals, tags and data, and report which index range
  belongs to whom. The 780-line linker is split by concern on the way: one instruction decoder (`instructions.ts`)
  replaces the two that existed, `layout.ts` assigns indices, `emit.ts` writes, `linker.ts` only orchestrates.
- `src/link/containment.ts`: check the **finished bytes** against those ranges. An unknown opcode, section or type fails.
- `src/isolate/`: compile each file alone on the Prepared path, replace its imports by stand-ins that pass values
  through a channel of numbers, optimize each file alone, link, check.
- No change to `src/ir/`, `src/codegen/` or the default compile path.

Acceptance criteria:

- An unchanged npm package runs with every file isolated and gives the same answers as in Node.
- A file that changes a built-in changes it only for itself.
- The check reports a foreign memory, a foreign function, an import and an export that is not a function of the entry.
- Quality: one instruction decoder, no unit over the size budgets, no duplicate of the linker's index mapping.

## Result

`compileIsolated(files, entry, { compile, optimize })` returns the module and, for each file, the functions it may call.
What it protects and what it leaves open: `docs/architecture/isolated-files.md`.

Measured 2026-12-24 on a shared 4-core cloud VM, Node 24, medians. The app uses `isCreditCard` and `escape` of validator
13.15.35, six files in all:

| | One module | Six isolated files |
|---|---:|---:|
| Size, optimized | 447 kB | 1,383 kB |
| Size, gzip | 91 kB | 325 kB |
| One call of the app | 42 µs | 110 µs |

Each file carries its own copy of the runtime, which is most of the size.

All 103 public files of validator, each isolated with what it imports and called with 17 strings: 70 give Node's
answers, 32 are refused, and `toDate` traps where Node returns null. Of the 32, 23 fail on Babel's `_typeof` helper (a
function that assigns to its own name), 5 throw while they start (cause not looked into), 2 have no default function and
2 use `import * as`.

## Not done

- Functions, class instances and regular expressions cannot cross, so packages that take callbacks do not work.
- Nothing lends memory without a copy yet.
- Files that import each other in a circle are refused.
- No command line option. The API is internal.
