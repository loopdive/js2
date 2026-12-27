---
id: 10108
title: "The website builds again: no named import from node:crypto in the compiler"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: critical
horizon: s
feasibility: easy
task_type: bug
area: website
goal: ir-full-coverage
sprint: current
related: [8896]
---

# The website builds again: no named import from node:crypto in the compiler

Since the older compiler left main (PR 9719, 2026-12-27 11:55 UTC) the website is not deployed. Its build stops
(run 52104754159):

    "createHash" is not exported by "__vite-browser-external", imported by "src/compiler/artifact-hash.ts"

The website bundles the compiler for browsers, where `node:crypto` is an empty module. A name imported from it is an
error, a namespace is not. The module that hashed before took the namespace; the new `artifact-hash.ts` took the name.

## Implementation Plan

- `src/compiler/artifact-hash.ts` imports the namespace. Nothing on the website asks for a hash.
- `tests/issue-10108-browser-bundle.test.ts` bundles the compiler for browsers with the website's own stand-ins for
  Node's modules (1.5 s) and joins the guard suite, so that the merge queue finds such an import before it is on main.

Acceptance: the test fails without the change and passes with it; the website's build passes.
