---
id: 9867
title: "A function's own `module` parameter is not the file's: packages that export a function"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: checker
language_feature: commonjs
es_edition: multi
goal: npm-library-support
related: [9750, 8815]
assignee: "ttraenkler/npm-tools"
origin: "ms, isexe, json-schema-traverse and locate-path on the runtimes page (2026-12-26)"
---

# #9867 — a function's own `module` parameter is not the file's

## Problem

```js
function load(cb) { var mod = { exports: {} }; cb(mod); return mod.exports; }
var f = load(function (module) { module.exports = function (v) { return v + 1; }; });
console.log("result " + f(2));
```

stopped with "TypeError: incompatible native builtin function". It ran with any other name for the parameter. Bundlers
write every CommonJS package in this form, so each one that exports a function failed.

## Implementation Plan

Measured 2026-12-26 on main 611d14cef1.

- **Cause.** In a JavaScript file, TypeScript answers `getSymbolAtLocation` of the `module` in `module.exports = x` with
  the export symbol of the file, although the name means a parameter there. `src/checker/binder-names.ts` (#9750) finds
  names in the binder's tables, which have it right, but left `require`, `module` and `exports` to TypeScript.
- **Change.** These names are looked up like all others. Only where no scope of the file declares one does TypeScript
  answer, as before. The exception moves out of `isVariable`, whose question it did not belong to.
- **Not changed.** `src/cjs-rewrite.ts` replaces the text `module.exports` by its spelling too. The IR path does not read
  that text, and the old compiler, which does, is being removed (#8896).

## Result

`ms` 2.1.3 and `json-schema-traverse` 1.0.0, bundled with esbuild, print what Node prints; on main both stop with the
error above. Tests: `tests/issue-9867-own-module-parameter.test.ts` (four shapes of bundles); the comparison of every
name with TypeScript's answer (`tests/issue-9750-names-from-the-binder.test.ts`) still holds.

The own `module` of a main file is still not in scope ("identifier module is not in scope"), as on main.
