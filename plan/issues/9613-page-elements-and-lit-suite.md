---
id: 9613
title: "A program's own page elements work; lit's whole test files run against a page"
status: in-progress
created: 2026-12-25
updated: 2026-12-25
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
| `src/ir-option/page-classes.ts` | program side of the page's classes: instances, fixed values, subclasses |
| `src/ir-option/page-library.ts`, `page-program.ts`, `page-reads.ts` | parts asked for by use; names found at run time go through a table of accessors |
| `src/runtime/page-elements.ts`, `page-host.ts` | page side: `class`, `define`, `element`, `has`; one wrapper per listener |
| `src/resolve.ts` | `platform: "web"` takes the `browser` branch of a package's `exports` and `imports` |
| `tests/dogfood/lit-upstream-suite.mjs` | lit's whole test files, joined with their helpers, on a jsdom page; the extractor is gone |

A name that the page's object does not have stays a property of the program's object, so that its value keeps its identity.
A table of accessors stands in for a proxy as prototype: `Object.setPrototypeOf(x, proxy)` aborts on the IR path.

## Result

629 of 629 scored tests pass on 2026-12-25 (local, one run per file; files were measured while the branch changed, so all
of them need one more run on the final state). That covers 44 of the 58 pinned files; the other 14 are the four
dev-mode files, the four style files and six small decorator files. `decorators/customElement_test` passes 2 of 2.

Reported, not hidden: 9 more tests fail in jsdom under Node too. `reactive-element_styling` passes 1 of 18 and
`lit-element_styling` 0 of 7 there, because jsdom lacks adopted style sheets: a gap of the test setup.

## Open before the pull request

- Merge main (PR 9406 changed the `page-*` files) and, if it is still open, PR 9417, on which this branch is based.
- Run the whole suite once more: `node --import tsx tests/dogfood/lit-upstream-suite.mjs --json`, or `--file=<part>`.
- Score the 14 files above, too: the real total is then above 629.
- Adversarial review in a fresh context.
- Next: `tests/dogfood/react-dom-upstream-suite.mjs` off the old compiler path in the same way (`DOGFOOD_PAGE=1`,
  `STANDALONE_COMPILE_OVERRIDES`, `runUpstreamFile`).
