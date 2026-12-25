---
id: 9420
title: "Land the open pull requests of the module lane in one merge-queue entry"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: process
area: ci
goal: dev-velocity
related: [8801, 8868, 9209, 9220, 9336, 9365]
loc-budget-allow:
  - src/compiler.ts
  - src/index.ts
  - src/ir/runtime/manifest.ts
---

# #9420: land the open pull requests of the module lane in one merge-queue entry

## Problem

The pull requests about modules conflict with main and with each other. One at a time, each landing sends the rest back
for a merge.

## Implementation Plan

- Merge the heads of the pull requests, unchanged, into one branch, and resolve each conflict in its merge commit.
- Acceptance: typecheck, lint, the ratchets and every root test file the branch changes pass on the final state, and a
  sample of test262's module files loses no verdict against main.

## Result

| Pull request | Contains | What it does |
| --- | --- | --- |
| 9109 | 8918, 8955 | modules that await, import cycles, default exports, generators of modules (#8974, #9034, #9041, #9042, #9043, #9209, #9269) |
| 9230 | 9191, 9217 | `import source`, `import defer`, six fixes (#9199, #9241, #9271, #9278, #9289, #9297, #9336, #9365) |
| 9087 | | the object printer only where a value may be an object (#9220) |

What the merges themselves changed, beyond a plain union of both sides:

- **One table of module helpers.** #9209 had put the helper symbols of module evaluation into one table, main (#9323)
  had given an `import()` a phase and #9336 a third helper. `src/shared/contracts/dynamic-import-helper.ts` keeps the
  table, with `namespace` as one more row, and `importCallHelper` beside it, the only symbol with a phase.
- **Await beside defer.** Before #9209 a module that awaits and that another one imports was refused, so the deferred
  modules of #9336 never met one. A program with both is still refused, now by its own rule
  (`refuseAwaitBesideDefer`, `src/ir/modules/prepared-import-refusals.ts`): the evaluation of a deferred module is
  synchronous, and the modules that await below it would have to run first.
- **The console library** (#9220) is asked for only where the program does not stand on a compiled realm library
  (#8759 of main), which no source library may join.
- **A default import of a TypeScript file** (found by the test of #8974, broken on main since #9265): a file parsed as
  a Module lost the import or export that makes it one, so the checker took `import f from "./lib.js"` of a `.ts` file
  for its namespace. `asModule` (`src/checker/parse-user-source.ts`) keeps that mark now.
- **`import defer x, * as ns`** is a SyntaxError that the rewriting of deferred imports (#9336) hid by dropping `x`. Such a
  declaration is left as it is now. The sample below found it.
- **`tests/issue-8812-builtin-expando.test.ts`** expected four programs to stop at `constructor` of a function, which main
  answers since #9416. They are compared with Node now.
- **Trains in front.** The branch contains `claude/train-text` (PR 9278, with #9418 and the web train), and
  `claude/train-eval-1` (PR 9277, with the built-ins of PR 9284), which land first.
- **Fewer copies, found while merging.** `hiddenScriptLexical` (`src/ir/prepared-program/program-source-units.ts`) and
  the rows of the flat text operations (`src/backend/wasmgc/resources/native-flat-text-rows.ts`) are units of their own.
- **`tests/issue-8572-prepared-uri-functions.test.ts` and `tests/issue-8612-prepared-escape-values.test.ts`** expected
  programs that change `encodeURI`, `decodeURI` or `escape` on the global object to stop. The name reads the changed
  property now, so they are compared with Node.
- **Budget grants** of the contained issues are restated above: `src/compiler.ts` and `src/index.ts` (#9220, the program that
  has run to its end while compiling) and `src/ir/runtime/manifest.ts` (#9241, one row for `Math.f16round`).

## Test262

267 files (module code, imports, `import()`, some of Function, Math, generators) on the IR path, standalone, against main
e2e8a41cca: 232 pass on main, 255 here. No file is lost.
