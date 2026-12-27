---
id: 10192
title: "An `import defer` that no code uses still requests its module"
status: done
sprint: current
created: 2026-12-27
completed: 2026-12-27
priority: low
goal: conformance
related: [9336, 9542, 9577]
---

# #10192 — Unused deferred imports

## Problem

`language/import/import-defer/errors/get-other-while-dep-evaluating-async/main.js` fails: a deferred module is evaluated
although a module that it defers itself is still being evaluated. ReadyForSyncExecution asks every module that the deferred
one requests, also one in the phase `defer` whose binding no code uses. The compiler drops that binding as unused (#9577),
and with it the name that says which module is requested (`src/test262/deferred-modules.ts`).

## Implementation Plan

- `src/unreached-declarations.ts` keeps the names of an import from the module of the deferred namespaces, as it does for
  an import that still has its phase.
- Acceptance: the file passes; a program without a deferred import keeps its bytes.

## Result

2026-12-27: the file passes.

Four files of the proposal of source phase imports stay open: `reexport-source-binding-named-import.js`,
`reexport-source-binding-namespace-get.js`, `namespace-unambiguous-if-import-source-and-export.js` and
`staging/source-phase-imports/module-source-prototype-chain.js`. They import `<module source>`, which the host has to
resolve to a module that has a source object, such as a WebAssembly module. js2 compiles only JavaScript modules, which
have none (#9365), and an object made up in the test host would test nothing of the compiler.
