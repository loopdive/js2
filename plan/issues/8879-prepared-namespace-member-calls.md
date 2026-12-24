---
id: 8879
title: "Prepared path: calling a member of a namespace import that is no plain function declaration"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8162]
---

# `ns.f()` where `f` is not a plain function declaration

`import * as D from "./lib.js"; D.f(2)` was refused (`D.f() has no direct-call plan`) unless `f` was a function
declaration the call reaches directly. A `const f = (x) => …`, a `var` that replaces itself (tslib's `__assign`), an
export the CommonJS loader makes (`let __cjs_export0`), a rewritten function declaration and `ns.f?.()` had no plan;
a function that reads `this` was refused because a direct call passes no namespace object.

Found in the npm corpus run of 2026-12-23: he, html-escaper, tslib and uri-js stop there.

## Implementation Plan

#8162 made the namespace object. A call the direct plan cannot serve is an ordinary member call on it, which gives the
right callee (read before the arguments, with its TDZ check) and the right `this` (§13.3.6.1 EvaluateCall).

- **Module:** `src/ir/modules/module-export-resolution.ts`. `readsNamespaceObject` already decides whether a module gets
  its object and whether a reference is lowered as one. It now also answers yes for such a call (`callsWithReceiver`).
- **Reuse:** `functionLikeReferencesOwnThis`, `callReadsBinding`; the object, its homes and its refusals are #8162's.
- **Simplified:** `resolveNamespaceMemberFunctionTarget` asks the same question, so the separate refusal of a `this`
  reader in `prepareSourceDirectCalls` is gone.
- **Correctness:** same results as Node, `this` included; a program without such a call keeps its bytes.
- **Quality:** one predicate decides; no change in `from-ast.ts`, no new lowering.

## Result

Measured 2026-12-23 on the head of PR 8771 (af4fc96a22) with the CommonJS loader of #8815 applied, corpus cases that
agree with Node:

| package | before | after |
|---|---|---|
| uri-js | 0/2, refused | 2/2 |
| tslib | 0/4, refused | 3/4; `__extends` stops at `Object.setPrototypeOf` of a function |
| html-escaper | 0/2, refused | 0/2, builds; stops at `replace` with a function replacement |
| he | 0/3, refused | 0/3, refused: a RegExp literal exceeds the constant-array storage |

Eight programs without such a call (a direct namespace call, a namespace read as a value, a named import) have
the same bytes before and after.

## Not done

- A module that runs no top-level code has no namespace object (#8162), so `ns.f()` of a `this` reader there, or of a
  barrel that only re-exports (ramda), is still refused.
- `export default <expression>` that nothing reads has no home, so a module with one still refuses the object, and
  `ns.default()` of such a module with it. An anonymous `export default function` still has no direct-call plan.
- A call through the object reads the property at run time. Measured 2026-12-24, 3 million calls, best of 5: a plain
  exported function called as `ns.f()` takes 27 ms before and after; a `const` arrow, refused before, takes 120 ms
  through the object and 36 ms by its named import, and the module that holds the object is 66.8 kB instead of 53.3 kB.
  Reading such an arrow from its home, as the named import does, would close that gap.
- `(ns.f)(1)`, the callee in parentheses, is still refused.
