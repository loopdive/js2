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

- `src/cjs-created-require.ts` (new): finds the calls of `createRequire(import.meta.url)` in an ES module and the calls
  of the constants that hold their result, and links those to the loaders that a CommonJS file's `require` calls.
- `src/cjs-module-loader.ts`: `requireFunction` takes the name and only what it reads, so both kinds of file share it, as
  they share the edits and the aborts.
- `src/resolve/cjs-loader-graph.ts`: the loader of `./x` is imported as `cjs:require:./x`, because the module may import
  `./x` too, which is another module of the graph.

### Acceptance

1. The programs of `tests/issue-8815-cjs-loader-graph.test.ts` named after this issue answer as Node, also as the graph's
   ES modules in Node.
2. A package without `createRequire` has the same graph as before.
3. Quality: no second `require` function and no second way to link one.

## Left out

`createRequire` of another file, and a `require` that is passed on and called with a name: the program ends there by name.
