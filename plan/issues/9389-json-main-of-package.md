---
id: 9389
title: "IR path: a JSON file that the CommonJS loader graph supplies can be imported as JSON"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: modules
goal: npm-library-support
related: [8815, 9014]
---

# #9389 — `import table from "table" with { type: "json" }` where the package's main file is JSON

## Problem

`stylelint` imports `@csstools/css-syntax-patches-for-csstree`, whose `main` is `dist/index.json`, with
`{ type: "json" }`. The loader graph (#8815) supplies an import of such a file as `dist/index.json.__import.js`, a name
the attribute check (#9014) did not know as JSON. It refused the whole program: "requested as json, and the program holds
or requests it under another type" (2026-12-25, 444 files).

## Implementation Plan

- `src/shared/contracts/typed-module.ts`, which holds the names a loader gives modules, gets the name of an imported
  CommonJS file (`importedCommonJsName`) and the test for a JSON file's module (`isJsonFileModule`).
- `src/resolve/cjs-loader-graph.ts` and `src/ir/modules/module-export-resolution.ts` use them. The spelling of the name
  and the private `isJsonFile` go.

### Acceptance

1. A JSON main file imported as JSON answers its value, also where a `require` loads it too.
2. A file requested under two types is refused as before (`tests/issue-9014-json-and-text-modules.test.ts`).
3. Quality: one place knows the name.

## Result

`tests/issue-9389-json-main-of-package.test.ts`.

## Left out

A package whose JSON main file has no declaration file beside it is not resolved (`src/resolve.ts` probes no `.json` for a
bare name), so the import stays unknown. No package of the npm page needs it.
