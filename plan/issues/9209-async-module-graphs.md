---
id: 9209
title: "Prepared path: a module that awaits may be imported by other modules"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
es_edition: ES2022
goal: ir-full-coverage
sprint: current
related: [8722, 8894, 9042]
---

# #9209 — Asynchronous evaluation of a module graph

## Problem

`import { x } from "./a.mjs"` where `a.mjs` has a top-level `await` was refused ("a module that another module imports
awaits"), and so was `import("./a.mjs")`. #8722 and #8894 left this step out. 20 test262 files up to ES2026 stop there
(`language/module-code/top-level-await/`, one in `language/expressions/dynamic-import/`; CI rows of main 3c14229844).

## Implementation Plan

What is known when the program is compiled stays there; the run time only knows how far each module has come and which
`import()` came first.

- `src/ir/modules/async-module-graph.ts`, pure and without AST: the depth-first order from a module, the cycles, and the
  modules each may wait for (§16.2.1.6.1.3 InnerModuleEvaluation). It reuses `evaluationOrder` and `strongComponents`.
- `programDynamicImports` answers the graph (`asyncGraph`) where a module other than the entry awaits. Then every module
  but the entry is `deferred`, the mechanism #8894 has for a module that startup does not run.
- `src/ir/modules/async-module-evaluation.ts`: each module has an evaluation home, a global with the promise of its
  evaluation and, in its TDZ slot, its state and its place among the modules started so far ([[AsyncEvaluationOrder]]).
  The homes are made as those of `import.meta` are (#8990). Shared functions, lifted as those of `import()`:
  `evaluateGraph` (Evaluate), `start` (one step of the walk), `resume` (runs a module whose requests are done), `watch`
  (ExecuteAsyncModule's reactions), `advance` (AsyncModuleExecutionFulfilled / Rejected: one pass in the order of the starts).
- The place decides at run time what depends on where a cycle was entered: its root is the member that started last, and a
  member waits for another one of the cycle only if that one started first.
- The entry's initializer starts the graph, and the graph calls it again for its body. So it stores the hoisted
  `undefined` of its globals and makes its function objects only the first time (`program-module-plans.ts`).
- `import()` waits for the evaluation promise before it answers, also for one that is rejected at once.
- **Removed:** `refuseAwaitedModule`'s arm for modules. The two symbol builders and the parser of
  `dynamic-import-helper.ts` are one table; `lowerModuleInitStatements` is split into instantiation and body; the module
  plans leave `program-source-units.ts`.

Acceptance: the files pass; the programs of `tests/issue-9209-async-module-graphs.test.ts` print what Node prints; the
805 programs of `scripts/prepared-byte-identity.mts` keep their bytes; no file with several modules is lost. Code quality:
no second evaluation order, no arm in from-ast, the graph's rules in one file that a unit test asks directly.

## Result

Measured 2026-12-25 on PR 8955 (head 5bd4054ab8) plus this change, IR path, CI's runner: 19 of the 20 files pass. The
last, `dynamic-import-of-waiting-module.js`, passes with the goal its metadata gives (Script). The runner compiles every
file under `language/module-code` as a module (`scripts/test262-module-goal.mjs`), and `asyncTest` then finds no `$DONE` on
the global object, whatever the compiler does.

## Left out

- The goal of the unflagged files under `language/module-code` in the runner (see above): a change of its own.
- `liftModuleEvaluation` (#8894), the evaluation of a deferred module where no module awaits, stays: it needs no promise,
  and those programs keep their bytes.
