---
id: 9719
title: "Object.getOwnPropertyDescriptor finds the members of a page's class"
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
related: [9168, 9298, 9706]
---

# #9719: `Object.getOwnPropertyDescriptor` finds the members of a page's class

## Problem

React follows the value of the inputs that it controls through the setter of the browser's class:

```js
Object.getOwnPropertyDescriptor(node.constructor.prototype, "value"); // undefined in js2
```

Its own tests take the setter as `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set`: 44 of the 44
tests of `DOMPropertyOperations-test.js` that Node passes stopped there with "Cannot read properties of undefined (reading
'set')" (own run, 2026-12-26).

A class of the page is a function of the program that sends each call to the page. Its `prototype` was the empty object that
every function has.

## Implementation Plan

- `src/ir-option/page-library.ts`: the new part `prototypes` gives such a function the `prototype` of `PageObject`, whose
  accessors work on every object of the page.
- `src/ir-option/page-program.ts`: only a program that reads `prototype` of a page's class or of an object's
  `constructor` gets the part.

Limit: all classes of the page share the one prototype. A program that changes a method on `HTMLInputElement.prototype`
changes it for all elements, in its own calls only.

## Acceptance criteria

- `tests/issue-9719.test.ts`: getter and setter work on an element, also behind a property of the same name on the element.
- Quality: one more part in the existing scheme, no second list of members.
