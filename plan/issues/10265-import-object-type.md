---
id: 10265
title: "TypeScript refuses the result of buildCompiledImports as an import object"
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bug
area: runtime
language_feature: host-interface
goal: npm-library-support
sprint: current
---

# #10265 — The type of the import object

## Problem

`WebAssembly.instantiate(binary, buildCompiledImports(result))` works, but TypeScript reports an error for it (0.71.0 and
main): `BuildImportsResult` also has the functions `setInstance` and `setExports`, and a function is no
`WebAssembly.ModuleImports`. An embedder written in TypeScript needs a cast.

## Implementation Plan

- `BuildImportsResult` (`src/runtime.ts`) is `WebAssembly.Imports` and the three members. `buildImports` adds the two
  functions with `Object.assign`, so the source needs no cast either.

## Acceptance criteria

- The guide's lines type-check without a cast (`tests/issue-10265-import-object-type.test.ts`).
- The object has the same members at run time.
