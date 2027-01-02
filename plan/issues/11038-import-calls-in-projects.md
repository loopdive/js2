---
id: 11038
title: "import() finds the files of a project"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: resolve
goal: npm-library-support
sprint: Backlog
---

# #11038 — import() finds the files of a project

## Problem

`compileProject` and the command line read a project by following its `import` declarations and `require` calls. A file
that only an `import()` names was not in the program:

```js
// main.mjs
import("./later.mjs").then(({ a }) => console.log(a));
```

`js2 main.mjs` refused that with "js2 does not support the module "./later.mjs" yet"; with unsupported code allowed the
call rejected with "Cannot find module". The IR path already runs such modules on their first `import()` (#8894), for
callers that supply all files themselves. Found with the own tests of `color-name` (#11039), whose one test file is
loaded by `import()`.

## Implementation Plan

#11046 landed the core of this first, for ES modules: a file that a literal `import()` names is in the program. What
follows is what both have, and this issue adds the calls in CommonJS files, JSON, one name that a file both requires and
imports, and files that cannot run.

- `src/shared/import-calls.ts`: `importExpressions(source)` lists the `import()` calls of a file. `dynamic-imports.ts` had
  that walk for itself and now uses it, as does `module-graph.ts`.
- `src/resolve/cjs-loader-graph.ts`: each file keeps the literal specifiers of its `import()` calls. When the graph of
  the declarations is complete, each of them adds its module in the same way as a declaration (`linkImport`, split from
  `linkImports`), but takes no part in the order in which startup loads CommonJS files. The IR path sees that the entry
  does not request such a module and defers it.
- A project supplies a JSON file as one module, which an `import` declaration reaches with and without
  `with { type: "json" }`. `import()` now does so too: `requestableTypesOf` is the one place that says it.
- A file may `require` and `import()` one specifier, for which a package can have two files, and a CommonJS file two
  modules. The required one then has a name of its own in that file.
- A CommonJS entry is an ES module in the program, without the names that Node finds in its exports. Where a late module
  imports the entry, it is loaded as any other CommonJS file.

Left as it was: a computed specifier adds no files, which is the subject of #10270 (PR 10054). A specifier that names no
file, or one of Node's own modules (`import("node:path")`), is still refused.

### Acceptance criteria

- Programs of several files print the same as in Node: a module that runs once and late, errors, packages, CommonJS, JSON.
- One walk over `import()` calls, one way to link an imported file.

## Result

`tests/issue-11038-import-calls-in-projects.test.ts`, four programs compared with Node.

A file with a syntax error, or one that only has types, is no module that can run. Only the `import()` that names it
fails then, as in Node, and the program is built (found by the work on #11045, which this issue replaces).
