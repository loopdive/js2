---
id: 11046
title: "A program on disk can't load its own files with `import()`"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: compiler
language_feature: dynamic-import
goal: npm-library-support
sprint: Backlog
related: [10270, 11027]
---

# #11046 — `import("./file.mjs")` in a program on disk

## Problem

`const m = await import("./lib.mjs")` in a program that `js2 main.mjs` or `compileProject` reads from disk was an error:
`js2 does not support the module "./lib.mjs" yet`. Inside a package it was a warning, and the call rejected with
`Cannot find module` at run time. The compiler can run such a module: it gets test262's that way. Only the reader of the
project (`src/resolve/cjs-loader-graph.ts`) followed `import` and `export` statements and `require`, and no `import()`.

Found in the own tests of color-convert (issue 11027), a script that the test setup loads with `import()`.

## Implementation Plan

- An ES module's `import()` calls with a literal name files of the program, as its statements do: `linkImports` visits
  both with the same resolution. What only an `import()` names is a load on demand (`leading: false`), as a `require` inside a function is, so CommonJS files behind it still run when they are asked for.
- `importExpressions` (`src/shared/import-calls.ts`) finds the calls. `importCalls` in `src/ir/modules/` had that walk
  and uses it now.
- The store of a watched project keeps the names beside those of the statements.

### Acceptance criteria

- `tests/issue-11046-import-of-project-files.test.ts`: the program prints what Node prints, on WasmGC and linear memory.
  Each file runs on its first `import()`, and never without one.
- No second resolver, and `src/ir/` gets smaller.

## Result

Done as planned.

Not in this issue, each as before (#11038 adds the first two and the early errors):

- `import()` in a CommonJS file, also in the entry. There one specifier can name two modules, that of `require` and that
  of `import()`. PR 10672 works on CommonJS files that import.
- `import("./data.json", { with: { type: "json" } })` is an error of the compile.
- A specifier that is no literal. Issue 10270 lets the caller list such files.

An early error in a file that only an `import()` names is an error of the compile, as in a file that a statement names.
Node rejects the promise.
