---
id: 11116
title: "`paths` of tsconfig.json come before the `exports` of a package"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: bug
area: modules
goal: npm-library-support
sprint: current
related: [6855, 9375, 11039, 11106]
assignee: "ttraenkler/claude-own-tests"
---

# `paths` of tsconfig.json come before the `exports` of a package

## Problem

The unit tests of `@anthropic-ai/sdk` import the package by its own name. Its `tsconfig.json` says
`"paths": { "@anthropic-ai/sdk/*": ["./src/*"] }`, its `package.json` `"exports": { "./*": "./dist/*.mjs" }`. js2 asked
`exports` first, and `paths` only where that had no file. So `…/internal/qs/utils` was the built `dist` file and
`…/internal/qs`, a folder, the one in `src`. The program had two copies of `utils`, and one of 116 tests of that folder
failed: a function was not equal to itself.

tsc and esbuild ask `paths` first.

## Implementation Plan

- `src/resolve.ts`, `ModuleResolver.resolve`: one list in order of who states a file for the name: `paths`, `exports`,
  `imports`. General rule: the project's own word comes before that of a package. It replaces two blocks that did the
  same for `exports` and for `imports`, and the same rule holds for a `require` in an ES module.
- `resolveMappedPath` asks TypeScript with the options of `paths` alone. Without `paths` nothing changes. A place that has no
  file, or only types, does not count, as before. What a dependency imports asks its packages first.

## Acceptance criteria

- [x] A name that `paths` map is that file, for `import` and `require`: `tests/issue-11116-tsconfig-paths-first.test.ts`.
- [x] A file imported by the package's name and by its path is there once (same file).
- [x] A project without `paths` resolves as before.

## Result

Done as planned. The review found that `paths` inherited from another folder started at the wrong one; that has a test.

Still different from tsc and esbuild, as before: `paths` that lead into `node_modules` (`react` to `preact`), to a JSON or
text file, or to a place with both a `.d.ts` and a `.js` file come after the package's `exports`.
