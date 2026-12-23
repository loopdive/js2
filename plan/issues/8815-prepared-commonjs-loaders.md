---
id: 8815
title: "Prepared path: every CommonJS file is an ES module with a loader"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: resolver
language_feature: commonjs
goal: npm-library-support
sprint: current
horizon: m
es_edition: n/a
related: [1279, 6663, 6725, 8054, 8162, 8549]
origin: "2026-12-23: npm packages on the Prepared path failed on how their modules were loaded, not on their code"
---
# #8815 — CommonJS files as ES modules with a loader

## Problem

The existing CommonJS rewrite (`src/cjs-rewrite.ts`) turns `module.exports = …`
and top-level `require` calls into ES imports and exports by pattern. What no
pattern covers stays in the text: a conditional `require`, `module.exports`
replaced later, `this === exports`, an `exports` alias, a missing module caught
by `try`. The Prepared path then refuses the program or gives a wrong answer.

## Implementation Plan

### Measurements before code

114 npm packages, each with cases compared with Node, main `a07db5270d`:

| module graph | packages with every case right | cases right |
| --- | --- | --- |
| `resolveAllImports` as it is | 30 | 78 |
| prototype: each file in a function, loaded on demand | 40 | 89 |

### Target structure

| file | owns |
| --- | --- |
| `src/cjs-module-loader.ts` | text of one module: the loader, the facade for ES importers, JSON |
| `src/cjs-export-names.ts` | the names an ES importer sees: the grammar of `cjs-module-lexer`, over the TypeScript AST |
| `src/resolve/cjs-loader-graph.ts` | `resolveCjsLoaderGraph`: files, edges, made modules |
| `src/resolve/cjs-load-order.ts` | which files ES evaluation order already runs when Node does |
| `src/resolve/module-specifiers.ts` | import and require specifiers of a file, shared with `resolveAllImports` and the barrel resolver, which each had their own copy |
| `src/resolve/keyed-project-graph.ts` | `keyedProjectGraph`, moved out of `src/resolve.ts` so that the loader graph does not import it back |

Reused: `ModuleResolver` and `keyedProjectGraph`, the
`NODE_ENV` fold of `src/cjs-standalone-env-fold.ts`, `resolvesToSourceBinding`
and `forEachOwnScopeUse` for scopes. No runtime dependency is added.

### Design

- **On demand.** The file is the body of a function of `module` and `exports`;
  `__cjs_load()` runs it once and returns `module.exports`. If the body throws,
  the next call runs it again, as in Node.
- **In order.** A file that ES modules evaluate exactly when Node loads it (every
  `require` on the way to it is the first thing its file does) keeps its
  declarations at the top level. This is needed, not only shorter: on demand,
  color-convert, base64-js and kind-of lose cases that main has, because the
  Prepared path lowers fewer declarations inside a function.
- **Cycles.** A `require` that closes a cycle goes through a module that holds
  the loader, so that the ES graph has no cycle.
- **`require` with no linked module** (built-in, computed, external, missing)
  throws `Cannot find module 'x'` with code `MODULE_NOT_FOUND` when it runs.
- **ES importers** get a facade: default is `module.exports`, named exports are
  those the lexer finds.
- **Opt-in.** Only callers of the Prepared path build this graph:
  `scripts/lib/npm-compat-driver-program.mjs`. The other pipeline keeps its
  rewrite and its output.

### Acceptance

- Correct: every program of the test file prints the same in Node with the
  original files, in Node with the made graph, and compiled. No case that main
  gets right is lost, and each package reaches at least the prototype.
- Quality: `resolveAllImports` shrinks; graphs of the other pipeline are
  byte-identical for the 114 drivers in three option sets.

## Result

Same 114 packages; no case that main gets right is lost.

| module graph | packages with every case right | cases right |
| --- | --- | --- |
| main | 30 | 78 |
| prototype | 40 | 89 |
| this issue | 43 | 102 |

New with every case right: escape-string-regexp, ansi-regex, strip-ansi,
decamelize, crc-32, murmurhash-js, pluralize, react-is, has-symbols, es-errors,
hasown, define-properties, postcss-value-parser.

Export names agree with `cjs-module-lexer` on 4,206 of 4,207 files of these
packages; for `date-fns/fp.cjs` its JavaScript build stops at 255 re-exports.

Compile and run time, best of two runs on a shared machine, main → this issue:

| package | compile ms | run ns per call |
| --- | --- | --- |
| ms | 673 → 692 | 2041 → 2094 |
| minimist | 3165 → 3242 | 56827 → 54338 |
| bytes | 1056 → 942 | 3244 → 3185 |
| fast-deep-equal | 1033 → 1055 | 8605 → 9124 |
| leven | 464 → 438 | 8028 → 7660 |
| brace-expansion | 2199 → 2157 | 15869 → 16258 |
| base64-js | 1263 → 1291 | 2409 → 2288 |
| color-convert | 3843 → 3942 | 1774 → 1736 |

All within the spread of two runs of one version (up to about 10%).

## Known limits

- The body of a CommonJS file becomes strict code, as with the old rewrite.
- `require` of an ES module: the graph is right in Node, but the Prepared path
  refuses a namespace used as a value (#8162). The ES module is evaluated with
  the program, not at the `require`.
- `__filename`, `__dirname`, `require.main` and `require.cache` are not provided.
- The error of a missing module has no "Require stack" text.
- `scripts/node-tests/graph.mts` keeps `resolveAllImports`: it compiles entries
  without `require` or `exports` as sloppy scripts, which a loader would make
  strict.
- to-regex-range (0 of 2), kind-of (3 of 7) and source-map-js (0 of 1) still
  fail as on main, on engine gaps and not on module loading.
