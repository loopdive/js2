---
id: 11045
title: "A project holds the files that its import() calls name"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: resolve
goal: npm-library-support
sprint: Backlog
parent: 11027
---

# #11045 — A project holds the files that its `import()` calls name

## Problem

`await import("./basic.test.js")` in a file of a project failed with "TypeError: Cannot find module", also where the
file exists: the graph of a project followed `import` statements and `require` only. 98 of lru-cache's own tests
failed for that reason (report of 2027-01-01, 411 of 515 passed).

## Implementation Plan

The IR path already runs a module that only `import()` reaches at the first call (#8894,
`src/ir/modules/dynamic-imports.ts`). Only the files were missing.

- `importCallSpecifiers` in `src/resolve/module-specifiers.ts` reads the literal names.
- `CjsLoaderGraph` links them as it links an `import`: `linkImport` is the shared part. It does so after the graph of
  all that is loaded without them, so the order in which those files run does not change.
- A name that leads to no file, to a declaration file or to one with a syntax error stays a rejected promise when it runs, not an error of the build.

### Acceptance criteria

- ES modules, TypeScript and CommonJS files, from either kind of file.
- No file runs before the first call for it. A rebuild does not parse unchanged files again.

## Result

Test: `tests/issue-11045-import-calls-in-projects.test.ts`.

## Not covered

- A file that parses but that the compiler refuses as a whole is an error of the build, also where only `import()`
  names it.
- Computed names. #10270 (PR 10054) gives the caller a way to list files for those.
- A CommonJS file that loads the same name with `require` and with `import()`: both reach the loader, as before.
