---
id: 9613
title: "A program's own page elements work; lit's whole test files run against a page"
status: done
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: bug
area: ir, runtime, tooling
language_feature: dom
goal: npm-library-support
sprint: current
related: [6855, 9168, 9298, 9394]
---

# A program's own page elements work

## Problem

lit scored 0 of 151 on the npm page (2026-12-25 17:00Z). Its suite cut single tests out of their files and had no page.
On the IR path a program had no `class extends HTMLElement`, no listener objects or listener options, no
`Node.ELEMENT_NODE`, no names of elements found at run time, and no `globalThis.document`.

## Implementation Plan

| Where | Change |
| --- | --- |
| `src/ir-option/page-classes.ts` | program side of the page's classes: instances, own values, subclasses, listeners, probes |
| `src/ir-option/page-library.ts`, `page-program.ts`, `page-reads.ts` | parts asked for by use; `globalThis.document` |
| `src/runtime/page-elements.ts`, `page-host.ts` | page side: `class`, `define`, `element`; one wrapper per listener |
| `src/resolve.ts` | `platform: "web"` takes the `browser` branch of a package's `exports` and `imports` |
| `src/ir/program/dynamic-class-heritage.ts` | a derived class whose parent hands back a proxy, as every element's is |
| `tests/dogfood/lit-upstream-suite.mjs` | lit's whole test files, joined with their helpers, on a jsdom page; the extractor is gone |
| `tests/dogfood/upstream-suite-runner.mjs` | awaits hooks, ends a suite where its last test ends, compares the names of the tests of both runs |

A name that the page's object does not have stays a property of the program's object, so that its value keeps its identity.

## Result

652 of the 652 tests that pass in Node also pass compiled by js2, in all 58 files (2026-12-26, this branch with main of
14:30Z, one run per file). `tests/dogfood/lit-upstream-suite.test.ts` holds that number, `tests/issue-9613-page-elements.test.ts`
the behaviour on both backends.

The run found a fault that main had since #9554: `let f = () => 1; f = null;` in a JavaScript file, with a closure over
`f`, did not compile, because the flow of types called a function an object. It has a type of its own now
(`tests/issue-9554-javascript-without-inference.test.ts`).

## What differs from a browser

- Reading or writing `globalThis.innerWidth` and other plain values warns; `window.innerWidth` works.
- All classes of the page share one prototype: `div.constructor` is not `HTMLDivElement`.
- `"title" in Element.prototype` is true when the program also asks for another class that has it.

Two of lit's files of styles (25 tests) fail in Node as well, because jsdom has no adopted style sheets.
