---
id: 9336
title: "Prepared path: import defer * as ns and deferred modules"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
es_edition: proposal
goal: ir-full-coverage
sprint: current
related: [8894, 9203, 9323]
---

# #9336 — Deferred modules

## Problem

The proposal "Deferred Module Evaluation" loads and links a module and evaluates it when code first asks its namespace
object for an export. The Prepared path compiled `import defer * as ns` as `import * as ns`, so the module ran too
early, and `import.defer()` of a module it holds aborted (#9323). `language/import/import-defer` has 103 files, which
the runner skips until issue 9306's change; 23 more under `language/expressions/dynamic-import` need the object.

## Implementation Plan

The deferred namespace object is a Proxy, and the order of evaluation is the algorithm of §16.2.1.6.1.3. Both are
written in JavaScript and compiled with the program, so the IR gains no runtime mechanism of its own.

- `src/test262/deferred-modules.ts` rewrites a program that defers a module: it adds one module and turns each
  `import defer * as ns from "m"` into an import of the object that module exports. The program no longer requests `m`,
  so startup leaves it out, as it does a module only an `import()` names (#8894).
- `src/test262/deferred-modules-text.ts` writes the added module: the status of every module of the deferred graphs,
  ReadyForSyncExecution, the evaluation with its import cycles and errors, and the Proxy.
- The one primitive it needs is `import.evaluate("m")`: run the body of one module once and answer its namespace
  object. It is a fourth phase of an import call (`src/shared/import-calls.ts`) that only that file may write.
- `src/ir/modules/dynamic-imports.ts` answers which module each `import.evaluate()` runs and which variable holds the
  object of `import.defer()`. The added module runs before all others; for a Script it is a deferred module itself.
- Quality: no second evaluation order in the IR, no new runtime helper but the primitive's.

Acceptance: `language/import/import-defer` passes but for the limits below; programs without a deferred import keep
their bytes.

## Result

- 222 of the 258 files of the two proposals pass that the runner's census measures (153 dynamic imports, 105 others);
  124 did after #9323. Of the 93 files of `language/import/import-defer` in that list, 77 pass, one is a negative test
  that is refused as it should be, and these stay open:
  - 8 files (and 4 dynamic imports) hold a module that awaits in an imported module: PR 9109;
  - 6 files call `Object.setPrototypeOf(x, ns)`, which the path cannot do with a Proxy yet;
  - `ignore-private-name-access.js` needs private fields to respect `Object.preventExtensions`, another proposal.
- The harness: a function of a host's harness Script is on the global object, so `asyncTest` finds `$DONE` there. The
  assembly now says so for a module too.

Limits:

- A startup module cannot run before its turn. A deferred use that would need that aborts with a message
  (`startupModuleBeforeItsTurn`) instead of a wrong order.
- A module that an `import()` is evaluating has the status "linked" for the added module: a deferred use of it in
  that moment throws no TypeError.
- In a Script the added module runs at the first `import.defer()`, so it sees built-ins the Script replaced before.
- A program with a deferred module compiles in about 7 s on a 4-core container, as it takes in most of the realm.

Found beside it: `Reflect.defineProperty(ns, "x", { value: other })` throws a TypeError for an ordinary namespace object
too, where it must answer false.

## Tests

`tests/issue-9336-deferred-modules.test.ts`.
