---
id: 9863
title: "Frontend: js2 reads programs with its own copy of TypeScript's parser"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: refactor
area: frontend
language_feature: parsing
es_edition: multi
goal: ir-full-coverage
related: [9382, 9554, 9818, 1029, 4218]
assignee: "ttraenkler/claude-typescript-parser"
origin: "Project lead, 2026-12-26: get rid of the `typescript` dependency faster. Step 4 of five, beside steps 2 and 3."
---

# #9863 — js2 reads programs with its own copy of TypeScript's parser

## Problem

js2 loads the whole `typescript` package (9.1 MB of JavaScript, 23 MB installed, about 360 ms to load) also where it only
needs syntax: 102 calls of `createSourceFile`, and predicates, enums and the node factory all over `src/`.

## Implementation Plan

- `scripts/import-typescript-syntax.mjs` writes `src/frontend/typescript-syntax/` from the installed package: all top-level
  statements of the bundle that the public names of the syntax files need, in the order of the bundle, nothing else. Of the
  table of messages it keeps those that the copy can report. The declarations are aliases of the package's, but only for the
  values that the copy has, so the type check finds a use of anything else.
- `ts` of `src/ts-api.ts` is that copy. The shape of the tree does not change, so nothing else in `src/` does.
- What still needs the package (checker, module resolution, project files, emitter) is in one module, `src/type-checker.ts`.
  js2's hosts give the checker the trees of the copy, so there is one tree per file.
- The package is pinned to the version of the copy: both must number kinds and flags alike.
- Clean-up on the way: the options of a project on disk leave `src/checker/index.ts` for `src/checker/project-options.ts`.

Acceptance: same trees, same bytes, no slower compile, no package import outside `src/type-checker.ts` but for the old
compiler's files, which #8896 removes.

## Results (2026-12-26, on 271d1918a)

| Measured | Result |
| --- | --- |
| Size of the copy | 1.1 MB, package 9.1 MB |
| Time to load it, median of 15 | 28 ms, package 361 ms |
| Trees of 76,447 files (all of test262, js2, npm packages), each with two sets of options | no difference |
| 290 programs (playground, benchmarks, every 307th file of test262), before and after | same bytes, same errors |
| Time to compile them, both runs side by side | 589 s, before 614 s |
| 78 test files that use the checker themselves | 40 of 1,805 tests fail, the same 40 fail without the change |

A start of js2 takes 24 ms longer for now, because every compile still loads the package, too. That ends when the checker is no
longer needed for a program.

## Left

- Once no program needs the checker (steps 2 and 3), `src/type-checker.ts` can load the package on demand, and module resolution
  and `tsconfig.json` need a source of their own: the same script can cut them out, about 0.4 MB more.
- The language service (`src/checker/language-service.ts`) parses with the package.
- `src/frontend/typescript-names.ts` passes five names of the package on to about 80 test files. They go when these files are
  sorted for #8896.
- The checker reads its `lib.*.d.ts` files from the package.
