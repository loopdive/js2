---
id: 9760
title: "The whole test suites of react and react-dom run against their published builds"
status: done
completed: 2026-12-26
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
  Before, the call threw. Bytes inside a list or a record of options (`postMessage(bytes, [bytes])`) are still only
  copied.
- `for (const [name, value] of headers)` and `headers.entries()` work on what the page iterates itself: `Headers`,
  `FormData`, `URLSearchParams`.

Small programs of the page keep their size (325 KB for one that sets `document.title`), because only a program that names
`toString`, `valueOf`, `Date`, `Headers` or the like gets these parts. In a program that finds members by names of run
time and touches prototypes, each read asks whether the prototype was changed: 2.6 instead of 1.7 microseconds.

## Limits

- All classes of the page share one prototype in a program, so a function put into `HTMLDialogElement.prototype` is also
  what a socket has under that name.
- `Object.defineProperty(globalThis, "Headers", { value })` does not reach code that says only `Headers`; an assignment
  does.
- Each object with a conversion of its own that crosses to the page stays in the memory of the program.

## Result

Measured on 2026-12-26 in a container with four cores, with `tests/dogfood/react-jest-suite.mjs`. A test counts if it
passes in Node.

| Package | Before | Now | Tests of `@gate`s that do not hold |
| --- | --- | --- | --- |
| react | 78 of 180 | 237 of 238 | 12 |
| react-dom | none ran | 2,845 of 2,865 | 383 |

`tests/dogfood/react-upstream-suite.test.ts` keeps these numbers as floors, and `tests/issue-9760-objects-for-the-page.test.ts`
tests the changes of the compiler on both backends. Seven programs of react-dom take 44 minutes to compile. All tests
that pass in Node when their file runs alone also pass there when files share a program.

What still fails:

- react: one test compares the words "is not a function"; js2 says "Value is not callable".
- react-dom, 4: a BigInt handed to the page. 2: a table of 400 child texts that takes more than five seconds, and the
  test after it. 2: an infinite loop whose message has a stack of components.
- react-dom, 12 single cases: clicks on elements within elements (3), forms (3), events in an iframe (2), a stream that is
  given up with a reason of its own (2), `keyCode` of a key event, and an environment without `CompositionEvent`.

## What a compiled program cannot do

- `error.stack` has no call frames, so React names components in its messages without a place in the code.

## What the suites leave out, and why

A test under a `@gate` that does not hold must fail, says React. Any fault of js2 makes it "pass", so these run but do not
count. The report has their number (`extraction.gated`).

These run in no form, neither in Node nor compiled, because all files of one program share one page:

- Files that make a page of their own (`jsdom`): 13 files of react-dom, about 403 tests.
- `*.internal*` files, which React does not run against its builds either.
- Files that need the unpublished `react-noop-renderer`.

About 30 tests of react-dom fail in Node here as well, mostly because this jsdom is newer than the one React uses (text in
`<noscript>`, the order of `fetchPriority`). They do not count.
