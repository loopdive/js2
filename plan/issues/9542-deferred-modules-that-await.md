---
id: 9542
title: "Prepared path: import defer in a program whose modules await"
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
related: [9209, 9306, 9336]
---

# #9542 — Deferred modules that await

## Problem

Issue 9336 brought `import defer * as ns` to the Prepared path and refused a program that also has a module with a
top-level `await`: "a module awaits in a program that defers one". The proposal "Deferred Module Evaluation" gives such
a program a meaning. The modules that await below a deferred one are evaluated where the deferred import stands, and the
first use of `ns` evaluates the rest at once. A use while one of them is still being evaluated throws a TypeError.

Measured on 2026-12-25 at main d2ee0c1967, IR path, proposals included: of the 250 test262 files with `import-defer` in
their path, 19 fail.

## Implementation Plan

Issue 9336 had an order of evaluation of its own, written in JavaScript in the module it adds; issue 9209 has another
one, in `async-module-evaluation.ts`, for graphs that await. One of the two goes: a program that defers a module always
has its graph evaluated by `async-module-evaluation.ts`, awaiting or not.

The run time decides the order, because `import()` may enter a cycle anywhere:

- `async-module-graph.ts` knows each module's requests, deferred ones marked. In place of a deferred module its importer
  may wait for the nearest modules below it that await.
- `async-module-evaluation.ts`: `start` is InnerModuleEvaluation of one module. It starts what the module requests
  first, where the graph had a fixed list of modules for each module that `import()` names. `search` is the search that
  GatherAsynchronousTransitiveDependencies and ReadyForSyncExecution share. `liftSyncEvaluation` is a use of a namespace.
- `deferred-modules-text.ts` keeps the namespace object only; its states, its order and its errors go, and with them
  `startupPlaces` in `deferred-modules.ts` and the parameter `begins` of `evaluationOrder`.
- `refuseAwaitBesideDefer` goes.

Acceptance: the refused files pass, no file of the 250 is lost, and the added JavaScript module has no evaluation logic.

## Result

Of the 250 files 244 pass, 13 more than before, and none is lost. The six that fail (`evaluation-triggers/*-super-get.js`)
give an object a Proxy as its prototype with `Object.setPrototypeOf`, which the Prepared path does not support yet. That
is a gap of its own.

A program without a deferred import and without a module that awaits takes the same path as before.

Known limits, each outside test262:

- `import.defer()` waits for several modules one after the other, not with `Promise.all`. It never rejects if the first
  one never settles and the second one fails.
- A module of a cycle that has run while the cycle's root still awaits counts as evaluated for a use of its deferred
  namespace. The proposal throws a TypeError.

`await import.defer("./self.mjs")` in a module that awaits never settles. That follows from the proposal: the module is
~evaluating-async~, so the call waits for its evaluation, as `await import("./self.mjs")` does.
