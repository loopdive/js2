---
id: 9710
title: "A bundle's part for the browser gives a program no page"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [9699, 9298, 9596]
---

# #9710: a bundle's part for the browser gives a program no page

## Problem

Rollup and webpack put this in front of a library (`esquery`, `acorn`):

```js
"object" == typeof exports && "undefined" != typeof module ? module.exports = t()
  : "function" == typeof define && define.amd ? define(t) : (e = e || self).esquery = t()
```

js2 saw that the program reads `self` and compiled it for a page. eslint then ran only where a host supplies a whole
page: without one, `x instanceof URL` threw a `TypeError`, because `URL` was the missing one of the page.

## Implementation Plan

- `src/ir-option/name-reads.ts`: `isGuarded` also holds in the last part of a conditional whose question always has the
  answer yes: `typeof globalThis`, or `typeof exports`/`typeof module` in a CommonJS module, compared with a string.
  `foldAmbientTypeofComparison` reads the comparison. Anything else (`=== "undefined"`, `||`) stays as it was.
- `src/cjs-module-loader.ts`: `isModuleObject` tells the `module` and `exports` that js2 gives a module, in its three
  forms, from the program's own. It asks the checker for the declaration, and a file that stores into the name keeps
  the page: `exports = module.exports = f` makes `typeof exports` a function.
- `COMMONJS_BODY` moves beside `LOADER_EXPORT` in `src/shared/contracts/cjs-loader-abi.ts`; the loader wrote it out.

## Acceptance criteria

- The bundle runs without imports, imported and required; a file with an `exports` of its own or another value in it keeps the page
  (`tests/issue-9710.test.ts`).
- Quality: one place decides which reads need a page; the comparison and the name of the loader's function have one definition each.
