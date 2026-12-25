---
id: 9551
title: "IR path: an ES module that creates Node's require loads its modules"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
language_feature: modules
goal: npm-library-support
related: [8815, 9384, 9389]
---

# #9551 — `const require = createRequire(import.meta.url)`

## Problem

`css-tree`, which `stylelint` uses, reads its JSON files so: `export const { version } = require("../package.json")`. The
loader graph (#8815) took such a `require` for a bundler's and rewrote the statement to `import { version } from …`,
without its `export` and with a name JSON does not have. The whole program was refused: "import of version resolves to no
binding" (2026-12-25, 448 files). The call of `createRequire` itself reads `import.meta.url`, which no compiled module has.

## Implementation Plan

- `src/cjs-created-require.ts` (new): finds the calls of `createRequire(import.meta.url)` in an ES module and what the
  file does with their results, in the form a CommonJS file's uses of `require` have (`RequireUses`). Of a constant only
  the file sees, every call by a literal name is linked to its loader; any other holder keeps a function `require`.
- `src/cjs-module-loader.ts`: `linkRequireCalls` and `requireFunction` serve both kinds of file.
- `src/resolve/cjs-loader-graph.ts`: `requiredModules` finds the modules for both. The loader of `./x` is imported as
  `cjs:require:./x`, because the module may import `./x` too, which is another module of the graph. The loaders are
  imported after the file's own imports: ES modules are evaluated in the order of their imports.

- `yargs-parser` needs two things beside it. An ES module of a package that reads the global `process` imports
  `node:process`, as a CommonJS file does (#9439); a program's own files import it themselves. And a package with a JSON
  file can import Node's modules: `joinNodeModules` parsed the JavaScript made of the file as JSON
  (`parseProgramFile` in `src/node-library/outline.ts`, which now serves both readers of a program's files).

### Acceptance

1. The programs of `tests/issue-8815-cjs-loader-graph.test.ts` named after this issue answer as Node, also as the graph's
   ES modules in Node.
2. A package without `createRequire` has the same graph as before.
3. Quality: no second `require` function and no second way to link one.

## Left out

- A name that is computed, or that reaches a held `require` other than as the first argument of a call of a name.
- The members of `require` but `main`: the program ends there by name. Of a held function only `resolve` does; the
  others are undefined.
- `createRequire` by other forms than `import.meta.url` and `.filename` (`new URL(…)`, a string conversion), or taken out
  of the module by a pattern.
- A cycle in which a CommonJS file requires an ES module whose created `require` loads that file while the module is
  evaluated: it throws, because the CommonJS file has not linked its loader yet.
- `createRequire` for another place. Asked for as a value (`createRequire ? … : …`, yargs-parser), it is a function that
  ends the program by name when it is called.
