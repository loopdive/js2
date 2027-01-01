---
id: 11047
title: "A declared namespace may list its exports"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: early-errors
goal: npm-library-support
sprint: Backlog
---

# #11047 — A declared namespace may list its exports

## Problem

The sources of `@anthropic-ai/sdk` give every class of an API resource a namespace with its types:

```ts
export declare namespace Versions {
  export { type VersionListParams as VersionListParams };
}
```

js2 refused each of them: "export declarations may only appear at the top level of a module". The rule is one of
JavaScript's syntax, and JavaScript has nothing in the place of a declared namespace. One test file of that package
reached 334 such places, so none of its tests that import `src/` could be compiled (measured 2027-01-01 at 2ae2a9de0).

## Implementation Plan

`checkModuleItemPosition` (`src/compiler/early-errors/module-rules.ts`) does not look into what `isErased`
(`src/shared/type-only-syntax.ts`) says that JavaScript has nothing for. No second list of such syntax.

Code quality: the existing predicate answers; no rule for namespaces alone.

## Acceptance criteria

- A program with such a namespace compiles and answers as in Node: `tests/issue-11047-declared-namespace-exports.test.ts`.
- An `export` in a block stays an error.

## Result

Both hold. The compile of that test file gets past this check.
