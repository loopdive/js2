---
id: 8990
title: "`import.meta` on the Prepared path"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: import-meta
es_edition: ES2020
goal: correctness
related: [8894, 8844, 8162]
---

# `import.meta` on the Prepared path

`import.meta` (§13.3.12.1) is one ordinary object per module. The Prepared path stops at it on main:
`unsupported expression kind MetaProperty`. `import()` (#8894) is there already.

## Implementation Plan

- **Its own module, `src/ir/modules/import-meta.ts`:** what declares the object's home (the module's first
  `import.meta`), what makes it, what reads it, and which member the code asks for.
- **Reused:** the homes of values a module's prologue fills (`declarationsReadAsValues`), as the module namespace
  objects (#8162) have. No new kind of storage.
- **No file, no URL.** A program compiled ahead of time has none (HostGetImportMetaProperties adds nothing). Code that
  asks for a member that Node defines (`url`, `dirname`, `filename`, `resolve`, `main`), or for a key that only the run
  time knows, is refused by name instead of answering `undefined`.
- **Import cycles:** a module on one may run before its own prologue. `import.meta` is refused by name there.
- **Removed duplicates:** the resolver's three spellings of "the home of a declaration" become one, and `isImportMeta`
  is shared by the early errors, the eval text check and the IR.

### Acceptance

- The program answers as Node 25 does; a member without an answer is a refusal, not a wrong value.
- No test262 file is lost, and programs without `import.meta` keep their bytes.
- Code quality: no second storage for a module's objects, no predicate written twice.

## Result

- IR path, standalone, 2026-12-24, all 27 test262 files that name `import.meta` (14 of them negative syntax tests the
  census skips), against main `f04c42c8a5`: 6 pass instead of 1.
- `import.meta` in the text of an `eval` or a `Function` is a SyntaxError in a Script.
- Tests: `tests/issue-8990-prepared-import-meta.test.ts`.

## Left out

- `new import.meta()`: TypeScript's parser does not read it as a `new` of `import.meta`, and the early error for
  `new import()` reports it (`import-meta-is-an-ordinary-object.js`).
- Literal `eval` and `Function` texts in a Module, and in the test262 harness (`not-accessible-from-direct-eval.js`,
  `goal-function-params-or-body.js`); the constructors of async functions and generators (3 files).
- A module that names `import.meta` and runs no top-level code is refused by name, as its namespace object is (#8162).
- An alias (`const meta = import.meta; meta.url`) answers `undefined`: the check reads the text at the `import.meta`.
