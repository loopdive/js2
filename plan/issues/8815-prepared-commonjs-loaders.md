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
depends_on: [8828]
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
| `src/cjs-wrapper-names.ts` | what a file does with the names of Node's module wrapper (`require`, `module`, `exports`, …), scope-correct; the one source for all passes |
| `src/resolve/cjs-load-order.ts` | which files ES evaluation order already runs when Node does |
| `src/resolve/cjs-leading-code.ts` | the code a file starts with that no other module can tell from code that runs earlier or later |
| `src/resolve/module-specifiers.ts` | import and require specifiers of a file, shared with `resolveAllImports` and the barrel resolver, which each had their own copy |
| `src/resolve/keyed-project-graph.ts` | `keyedProjectGraph`, moved out of `src/resolve.ts` so that the loader graph does not import it back |

Reused: `ModuleResolver` and `keyedProjectGraph`, the
`NODE_ENV` fold of `src/cjs-standalone-env-fold.ts`, `resolvesToSourceBinding`
and `forEachOwnScopeUse` for scopes. No runtime dependency is added.

### Design

- **On demand.** The file is the body of a function of `module` and `exports`;
  `__cjs_load()` runs it once and returns `module.exports`. If the body throws,
  the next call runs it again, as in Node.
- **In order.** A file that ES modules evaluate exactly when Node loads it (before
  every `require` on the way to it, its file only makes values: functions,
  literals, exports) keeps its declarations at the top level. So does a file that
  does nothing else at all and requires only such files: it has no order. That
  leaves 87 of the 337 CommonJS files of the packages in a function; with only
  `var x = require(…)` as leading code it was 230. This is needed, not only shorter: on demand,
  color-convert, base64-js and kind-of lose cases that main has, because the
  Prepared path lowers fewer declarations inside a function.
- **Cycles.** A `require` that closes a cycle goes through a module that holds
  the loader, so that the ES graph has no cycle.
- **`require` with no linked module** (built-in, external, missing) throws
  `Cannot find module 'x'` with code `MODULE_NOT_FOUND` when it runs.
- **`require` as a value** (an alias, TypeScript's UMD wrapper, `.map(require)`)
  is a function that knows every name the file calls anything named or aliased
  with. For any other name it must not throw, since a `catch` would hide a module
  that is there: it ends the program in a function whose name says why
  (`__cjs_unsupported_require_of_a_computed_name`). `require.resolve`,
  `module.parent` and its like, `__dirname` and the module's `arguments` do too.
- **ES importers** get a facade: default is `module.exports`, named exports are
  those the lexer finds, none for JSON. Each is read once, when the file has run;
  one that is no own property, or whose getter throws, is undefined, as in Node.
- **JSON** is an object literal, or `JSON.parse` of the text if a key is
  `__proto__` (asked of the parsed value: the key may be escaped) or if the text
  is not valid, which then throws where it is required.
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
| this issue, on the module order of #8828 | 43 | 103 |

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

- The body of a CommonJS file becomes strict code, as with the old rewrite. This
  can change an answer without an error: `this` of a plain call is `undefined`
  and not the global object, `arguments[0] = x` does not write the parameter, a
  function declared in a block is not visible after it. A store to a frozen
  property or to an undeclared name throws, or the program is refused.
- `module.parent`, `id`, `filename`, `loaded`, `children`, `path`, `paths`,
  `require.resolve`, `require.cache`, `__filename`, `__dirname` and the module's
  own `arguments` end the program when they are used. Through an alias of
  `module` (`var m = module; m.parent`) the member is `undefined`.
- The compiler builds and runs a program with such a function; a CI benchmark
  (`compilePreparedBenchmark`) takes no function without a body, so there it is a
  refusal even if the function is never called. Of the 114 packages that touches
  lodash, lodash.isequal, lodash.merge and moment, which fail earlier today.
- A literal name in a list (`["./a"].map(require)`) is not linked: the call ends
  the program.
- Built-in modules fail as missing ones do, and `process` does not exist, so code
  that asks for either may choose another branch than in Node. A store into
  `process.env` throws; reads in the same file then throw too, those in another
  file still give the value of the compile.
- `require` of an ES module: the graph is right in Node, but the Prepared path
  refuses a namespace used as a value (#8162). The ES module is evaluated with
  the program, not at the `require`.
- A file loaded on demand (one on a `require` cycle, required after other
  effects, or with a `return` outside a function) is a function body, where the Prepared path refuses some programs it
  takes at the top level: a counter that an inner function writes, a block that
  declares a parameter's name again. main compiles some of those by moving the
  `require` ahead of the effects.
- Another module's change to a built-in prototype before a file is loaded is not
  seen as an order between the two if the file only makes values.
- The error of a missing module has no "Require stack" text.
- `scripts/node-tests/graph.mts` keeps `resolveAllImports`: it compiles entries
  without `require` or `exports` as sloppy scripts, which a loader would make
  strict.
- to-regex-range (0 of 2), kind-of (3 of 7) and source-map-js (0 of 1) still
  fail as on main, on engine gaps and not on module loading.
