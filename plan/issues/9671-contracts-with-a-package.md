---
id: 9671
title: "Contracts: the app states what it accepts from a package"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: isolation
language_feature: modules
goal: npm-library-support
depends_on: [9505, 9655]
---

# #9671: contracts with a package

No wall helps against a package that gives a wrong answer. On `/demos/module-sandbox/` the attack "Lie" succeeds in every
build. A proof that an answer is right would need its specification, and often as much work as the answer. The app can
state bounds, though, and types.

Decision of the project lead (2026-12-25): contracts for values from a package, after the copies between boxes (#9655).

## Implementation Plan

- The contract is a declaration file with `@ensures`. No new syntax, and TypeScript and editors read it already.
- `src/isolate/contracts/`: `index.ts` (which imports lead to the generated module), `module.ts` (that module), `readers.ts`
  (a function for each type). It only changes sources, before `compileIsolated` or `keepObjectsApart`.
- `parseFile` already resolves and rewrites imports. It gets a parameter for the file to import instead, so there is no
  second rewriting of imports.
- What was proven is left out by the compiler's own type analysis, not by a second one.

Acceptance:

- The app never gets a value that breaks the types or a condition, also from getters, proxies and later changes.
- What a contract cannot check is an error with file and line, never silently accepted.
- The page's sum is not slower.

## Result

`tests/issue-9671-contracts.test.ts`. On the page a total that is a thousand times too high is refused in all three
WebAssembly builds. A new row shows a total that is one too high, which passes everywhere. One sum of the merged build
takes 1.92 µs as before (1.91), measured by `scripts/module-sandbox/build.mts` on 2026-12-26.

## Not done

- No option on the command line, as for `compileIsolated`.
- Arguments of callbacks are not checked, and functions, classes, dates and typed arrays cannot stand in a contract.
