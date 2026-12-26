---
id: 9760
title: "The whole test suites of react and react-dom run against their published builds"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: bug
area: ir, runtime, tooling
language_feature: dom
goal: npm-library-support
sprint: current
related: [9168, 9298, 9613]
---

# The whole test suites of react and react-dom run against their published builds

## Problem

The npm page said 78 of 180 for react and "blocked" for react-dom (2026-12-25 17:00Z). Both suites cut single tests out of
their files and ran them against stand-ins for React's tools; react's tests that render had no react-dom at all.

## Implementation Plan

React's own CI runs its test files against the published builds (`scripts/jest/config.build.js`). The suite does the same.

| Where | Change |
| --- | --- |
| `tests/dogfood/react-jest-program.mjs` | joins whole test files, React's own test tools and the pinned packages into one program |
| `tests/dogfood/react-jest-shim.mjs` | Jest's modules, mocks and timers for that program |
| `tests/dogfood/react-jest-suite.mjs` | runs a package's files in Node, then compiled; replaces six older files |
| `src/ir-option/page-library.ts`, `src/runtime/page-host.ts` | the page's copy of an object converts as the object does; iterators, bytes given away |
| `src/ir-option/page-reads.ts` | finds the page's classes that a program replaces |

An object that a program gives to the page crosses as a copy of its own entries. Its inherited `toString` and `valueOf`
now cross too, as functions that ask the object, and are no entries of the copy.

What the suites (and hono's) showed beyond that, each with a row in `tests/issue-9760-objects-for-the-page.test.ts`:

- A function that a program puts into `HTMLElement.prototype` is what the page's elements have.
- A class of the page that a program replaces through `globalThis` (a polyfill does) is what its name alone stands for.
- Bytes that the page gives away, as `controller.enqueue(view)` of a stream of bytes does, are gone in the program too.
  Before, the call threw.
- `for (const [name, value] of headers)` and `headers.entries()` work on what the page iterates itself: `Headers`,
  `FormData`, `URLSearchParams`.

## Result

RESULT

## What a compiled program cannot do

- `error.stack` has no call frames, so React names components in its messages without a place in the code.

## What the suites leave out, and why

These run in no form, neither in Node nor compiled, because all files of one program share one page:

- Files that make a page of their own (`jsdom`): 13 files of react-dom, about 403 tests.
- `*.internal*` files, which React does not run against its builds either.
- Files that need the unpublished `react-noop-renderer`.

About 30 tests of react-dom fail in Node here as well, mostly because this jsdom is newer than the one React uses (text in
`<noscript>`, the order of `fetchPriority`). They do not count.
