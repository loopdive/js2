---
id: 9078
title: "Isolate whole npm packages as one box each, and close the ways a hostile box could forge messages"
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
related: [904, 1046, 9056]
---

# #9078 — isolated npm packages

## Problem

#9056 gives every file its own memory inside one Wasm module. Each file then carries its own copy of the runtime, and files
of one package cannot share a regular expression, a class or a callback. Most programs need the wall between packages,
not between the files of a package.

A second review of #9056 also got past the isolation:

- A getter on an object that is being passed called the hostile box, which wrote into the same channel. The hostile box
  could so change what another box received ("paid 999 to mallory").
- The check took the list of allowed calls from the compiled box, so a wrong optimizer could redirect an import.
- The check did not cover every index space, overlapping ranges or the start function.

## Implementation Plan

- `src/isolate/packages.ts`: `packageOf` names the package of a file. `compileIsolated` takes `boxOf` and builds one box
  per name. `module-graph.ts` groups files into boxes, follows re-exports and refuses circles between boxes;
  `parse-file.ts` (split from it) reads one file and resolves imports as Node does, nested `node_modules` included.
- `src/isolate/channel.ts`: a strict order (`begin`, `put`, `end`, `take`). Anything else traps, so the protection of a
  message does not depend on code inside a box.
- `src/isolate/membrane.ts`: a message is complete before it is sent and is taken whole before it is read. The code for
  `Uint8Array` is left out when no file names it.
- `src/isolate/bridge.ts`: one function per call between boxes, which turns an exception into a trap.
- `src/link/containment.ts`: look up allowed calls in the module that owns them; check that the owners cover every index
  exactly once, and that the start function only calls start functions.
- No change to `src/ir/`, `src/codegen/` or the default compile path.

Acceptance criteria:

- Every attack found in review is a test that fails without its fix.
- A program that is isolated per package gives the same answers as with one box per file.
- Code quality: one concern per module, no second copy of the decoder, the codec or the import resolution.

## Results (2026-12-24)

Shop example (an app of two files, validator's `isCreditCard` and `escape`), Linear backend, Node on a shared 4-core VM:

| | gzip | Brotli | one checkout, median |
|---|---|---|---|
| One js2 module, no walls inside | 75 kB | 57 kB | 41 µs |
| One box per package (2) | 119 kB | 71 kB | 46 µs |
| One box per file (6) | 281 kB | 110 kB | 89 µs |

validator 13.15.35, 103 public files, 17 inputs each, compared with Node: 95 are right with one box per package,
89 with one box per file.

One shared read-only copy of the runtime is not possible: a Wasm instruction names its memory by a constant, so code that
touches memory belongs to one box. Only 2 of 914 kB of code touches none.

Review: a fresh reviewer attacked the code in three rounds, with JavaScript and with altered bytes. The last round did not
get past boxes per file or per package. It found one way with self-chosen box names (names that differ only by a byte
order mark), which is fixed and tested. No outside audit has been done.

## Not done

- Callbacks, class instances and regular expressions between boxes.
- Lending a buffer instead of copying it.
- A CLI option.
