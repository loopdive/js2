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
  Anything else (`=== "undefined"`, `||`, a parameter of the program's own) stays as it was.
- `src/cjs-module-loader.ts`: `isModuleObject` tells the `module` and `exports` that js2 gives a module from the program's own,
  in all three forms that js2 gives a CommonJS module.

## Acceptance criteria

- The bundle runs without imports, imported and required; a program's own `exports` parameter still gets the page
  (`tests/issue-9710.test.ts`).
- Quality: one place decides which reads need a page; the names of js2's CommonJS forms exist once in each module.
