---
id: 10226
title: "A bundle of CommonJS modules is not a CommonJS module"
status: done
created: 2026-12-28
completed: 2026-12-28
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: modules
goal: correctness
related: [1279, 6751, 8815, 9942]
---
# #10226 — A bundle of CommonJS modules is not a CommonJS module

## Problem

    var require_a = __commonJS({
      "a.js"(exports, module) { module.exports = function (x) { return x + 1; }; }
    });

esbuild writes this for `a.js`. `src/cjs-rewrite.ts` compared names only. It took this `module.exports` for the one of the
whole file and stored the function there, so the bundle found `{}`: "TypeError: called value is not a function". The fault
is old. It shows since #9942, as the command line now compiles every program with `compileProject`. In the last measurement
27 of 50 npm packages ran in Wasmtime, 42 before.

## Implementation Plan

`src/cjs-rewrite.ts` only. `isWrapperName` (`src/cjs-wrapper-names.ts`) tells already whether a scope inside the file binds
the name. Two predicates on it, `isModuleExports` and `isExportReference`, replace the five spelled out comparisons.

A file counts as CommonJS if it uses its own `module` or `exports` in any way. A UMD library may only hand them on:
`factory(exports)`. The old comparison found those by the `exports.a` inside the factory.

## Acceptance criteria

- The bundle runs as an entry file, and its text stays as it is.
- UMD libraries keep their exports.
- Code quality: one place that knows what `module.exports` of the file is.

## Result (2026-12-28)

Bundles of semver, ms, picomatch, debug and commander, compiled by the command line with `--target wasi -O`, print the
same in Wasmtime 41 as in Node. `tests/issue-10226` fails without the change.

A fresh review compared the rewrite of 1,942 files of npm packages with that of main. It found that the first version,
which asked for `exports.a` only, left ten UMD libraries without exports; none is left. The rewrite takes the same time on
big files (typescript.js, 9.1 MB: 1.0 s) and 0.9 s instead of 6.9 s on a bundle of 8,000 modules.
