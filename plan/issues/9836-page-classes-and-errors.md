---
id: 9836
title: "Each class of the page has its own prototype in a program, and errors and BigInts cross as what they are"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: bug
area: ir, runtime
language_feature: dom
goal: npm-library-support
sprint: current
related: [9168, 9613, 9760]
---

# Each class of the page has its own prototype in a program, and errors and BigInts cross as what they are

## Problem

20 tests of react-dom's own suite failed compiled (issue 9760, 2026-12-26). Most came from how a program and its page
exchange values:

- All classes of the page shared one prototype. A test file of React sets `FormData.prototype.constructor`, and from then
  on `input.constructor` was that function too. A library that patches `XMLHttpRequest.prototype.open` also changed
  `window.open` and `dialog.open`.
- An error crossed as a copy each time: `signal.reason` was not the error that the program had passed to `abort`, and not
  even the same object at two reads.
- A `BigInt` handed to the page threw.
- `formData.forEach(callback, self)` called back with a copy of `self`.
- The window of an `<iframe>` was `null`, also for a program that has its page to itself.
- `delete window.X` brought the page's own `X` back when the program had put an object there.

## Implementation Plan

| Where | Change |
| --- | --- |
| `src/ir-option/page-classes.ts`, `src/runtime/page-host.ts` | operations `prototype` and `members`: a program that uses prototypes gets one for each of the page's, linked as there |
| `src/ir-option/page-objects.ts` | taken out of `page-library.ts`: how a program finds the page's members; reads go through the prototypes |
| `src/ir-option/page-errors.ts`, `src/runtime/page-errors.ts` | errors cross with a number; each side keeps the last 256 |
| `src/shared/contracts/page-abi.ts`, `src/runtime/page-line.ts` | tag for a `BigInt`, the number of an error |

Only a program that names the `prototype` of a page's class or of an `x.constructor`, or extends such a class, asks for
prototypes: one more request for each object of the page that it meets, and one list of names for each class.

Quality: the two ways to find members (by written names, by names of run time) and the two states of prototypes stay in
one module; the check whether a prototype was changed, which each read paid for, is gone.

## Limits

- Each side keeps the last 256 errors of its own and of the other's. An older one, or one whose name or message changed
  since, comes back as a copy.
- A program that compares `x.constructor` with a class of the page, and names no prototype, still finds them different.
- `delete X.prototype.member` does not hide the member from `"member" in object`.
- `Function(text)` with a text that is only known at run time stays unsupported: js2 compiles ahead of time.

## Result

Measured on 2026-12-26 in a container with four cores: 2,861 of 2,865 tests of react-dom pass, 2,845 before (`node
--import tsx tests/dogfood/react-jest-suite.mjs --package=react-dom`). Two of the 16 new ones only needed time: the setup
gave every test on a page five seconds, and their file asks for 30 (`jest.setTimeout(30000)`). The longest took 27.5
here. The setup now gives 120, because a test that runs out of time fails the ones after it too.

What still fails: two compare a stack of components, which React builds from the call frames of `error.stack`, and js2
has none; one is `delete KeyboardEvent.prototype.charCode`, one runs `Function(text)` (see Limits).

In a program that finds members by names of run time and uses prototypes, 100,000 reads of `input.value` take 2.5
microseconds each instead of 7.2, a call of a method 3.3 instead of 6.2, and `createElement` 14 as before (both measured
side by side). A program that only sets `document.title` grows from 325 to 328 KB, for the errors.

`tests/issue-9836-page-classes-and-errors.test.ts` tests all of it on both backends, with and without names of run time.
