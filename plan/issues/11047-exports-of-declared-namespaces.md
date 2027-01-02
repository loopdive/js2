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

Other rules had the same cause. `const` without a value in a declared namespace, `eval` as the parameter of an abstract
method, and `yield` as the parameter of a declared function were refused too.

## Implementation Plan

One rule: an early error is one of JavaScript's text, so the checks in `src/compiler/early-errors/` do not look into
what `isErased` (`src/shared/type-only-syntax.ts`) says that JavaScript has nothing for. It applies in `runNodeChecks`,
`checkModuleItemPosition`, `checkReservedIdentifiers` and `checkDuplicateExportNames`. That replaces their own
exceptions for `declare const` and for the signatures of overloads.

A method of an object literal without a body is no signature, so `isErased` says no there, and it stays an error.

Code quality: the existing predicate answers, and two special cases go.

## Acceptance criteria

- Programs with such declarations compile and answer as in Node: `tests/issue-11047-declared-namespace-exports.test.ts`.
- An `export` or `import` in a block, a `const` without a value and a method without a body stay errors.

## Result

All hold. The test file of `@anthropic-ai/sdk` gets past these checks.
