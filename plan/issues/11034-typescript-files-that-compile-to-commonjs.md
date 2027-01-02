---
id: 11034
title: "TypeScript files that compile to CommonJS: named imports, __dirname"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: resolve
goal: npm-library-support
sprint: Backlog
parent: 11027
---

# #11034 — TypeScript files that compile to CommonJS: named imports, `__dirname`

## Problem

None of postcss's own tests (678 in Node) ran in js2, measured 2027-01-01 on f4fa6d17e. Its tests are `.ts` files of a
package without `"type": "module"`, which TypeScript (and tsx) compile to CommonJS. js2 keeps their `import`s, so it
applied the rules of an ES module:

- `import { list } from "../lib/postcss.js"`: "import of list resolves to no binding". Node's lexer finds no names in
  `module.exports = postcss; postcss.list = list`, but the compiled file reads `require("../lib/postcss.js").list`.
- `__dirname` was not defined.

## Implementation Plan

One rule in `src/resolve/cjs-loader-graph.ts`, `compilesToCommonJs`: a `.ts` or `.tsx` file of a package that is not
`"type": "module"`. It stays an ES module in the graph, with what CommonJS gives it:

- The module that stands for a CommonJS file to its importers also exports the names that such files import. Each name
  is a member of `module.exports`, undefined where there is none.
- `__filename`, `__dirname` and `require.resolve` become guest paths, by the path that a CommonJS entry already takes
  (`entryPaths`).

### Acceptance criteria

- No change for programs of `.mts` files and packages of `"type": "module"`: a name that Node does not find stays an error.
- No second way to answer paths or to write the module for importers.

## Result

Test: `tests/issue-11034-typescript-commonjs-named-imports.test.ts`.

## Not covered

- As for all imports of a CommonJS module, a member is read once, when the module has run. Compiled CommonJS would also
  see a value that the module sets later.
- `import * as ns` of a CommonJS module holds the names that the lexer finds or that a file imports by name.
- The default import is `module.exports`, as in Node, also where the module sets `__esModule`.
