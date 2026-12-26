---
id: 9847
title: "Web programs take the files that a package names for browsers, and the page's objects say what they are"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: bug
area: compiler, ir
language_feature: modules, dom
goal: npm-library-support
sprint: current
related: [9168, 9434, 9760, 9836]
---

# Web programs take the files that a package names for browsers, and the page's objects say what they are

## Problem

58 of 231 tests of axios's own suite passed compiled (npm page, 2026-12-25 17:00Z). Most files did not even compile:
axios reaches Node's `http` from its adapters, and a web program has none. Axios says in the `browser` field of its
package.json which files stand for these on a page. Bundlers follow that convention
(https://github.com/defunctzombie/package-browser-field-spec); js2 only knew the `browser` condition of `exports`.

The files that compiled then showed three faults of the page's objects:

- `Object.prototype.toString.call(new FormData())` was `[object Object]`, so that axios took it for no `FormData`.
- `signal.unsubscribe` was a function on every object of the page, because the page's `PushSubscription` has such a
  method. A program that adds the member to some objects, and asks for it first, called what is not there.
- In JavaScript a program whose first use of the page is `document.title = "…"` failed with "document is not defined":
  the checker takes such an assignment for a declaration of `document`.

## Implementation Plan

| Where | Change |
| --- | --- |
| `src/resolve/browser-files.ts` (new) | reads the field: other files, other modules, `false` for nothing, and a text for the main file unless `exports` names that |
| `src/resolve/cjs-loader-graph.ts`, `src/resolve.ts` | each `import` and `require` of a web program asks it, at one place |
| `src/shared/contracts/page-abi.ts`, `src/ir-option/page-library.ts`, `src/runtime/page-host.ts` | the page's objects have `Symbol.toStringTag` where the program may ask for it; one prefix names each member whose key is a symbol |
| `src/ir-option/page-program.ts` | a method's name that the program assigns is a property, which each object of the page is asked for |
| `src/ir-option/page-reads.ts` | an assignment declares no global |

Quality: the special case for `Symbol.iterator` became the general one for symbols.

## Limits

- Programs for Node, for WASI and without a platform do not read the field, as Node does not.
- A method's name that the program only asks for, and never assigns, still looks present on each of the page's objects.

- A program that never names `toStringTag`, nor `toString` as a value, gets `[object Object]` for the text of a page's
  object, as before. The tag costs 19 KB, so only programs that may ask for it carry it.

## Result

217 of 231 tests of axios pass, measured on 2026-12-26 with `node --import tsx tests/dogfood/axios-upstream-suite.mjs`.
12 of the others use Node's `Buffer`, which a web program does not have. Two test `platform.generateString`, which
axios's files for browsers leave out.

`tests/issue-9847-browser-files.test.ts` and `tests/issue-9847-page-kinds.test.ts` test it.
