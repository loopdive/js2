---
id: 10072
title: "Hold built-ins reached through an imported global object"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: npm-library-support
related: [9132, 9345, 9730, 10040, 10073]
---

## Problem

A module exports a binding that holds the global object. Another module
imports it and reads a built-in property. The standalone IR can stop at
`unmodelled:%GlobalObject%` during module initialization because the reader
does not spell the global object itself and its import has its own symbol.
For instance, lodash-es 4.18.1 has `_root.js` export the result of a fallback
through `Function('return this')()` and `_Symbol.js` read `root.Symbol`.

## Implementation Plan

- In `src/ir/realm/global-names-by-key.ts`, separate the discovery of source
  files and receiver bindings from the collection of keys beside them.
  Retain the current scan for files spelling the global object.
- Resolve local ESM aliases through the checker's symbols and the existing
  import helpers. Include only readers that import a known holder or a
  function returning it. Reuse the current local propagation and key rules.
  Keep shadowing, unrelated modules and unknown receivers separate.
- Index the local imports by target once. Queue each newly discovered
  symbol once per role, and gather the readers of those symbols into a
  set. Visit those readers to find any further exported holders or
  functions. This keeps import cycles finite without repeated resolution.
  Share receiver discovery across key scans of the same checked sources.
- Cover default imports, renaming, re-exports, return values, another local
  binding, reverse source order and unrelated same-spelling objects in
  `tests/issue-10072-global-import.test.ts`. Check actual module initialization
  against Node. Verify the pinned package's words and kebabCase operations
  against the public entry with the static and runtime inputs.
- Keep package resolution, benchmark wiring and package sources unchanged.
  The quality goal is one binding analysis shared by all key rules, no
  scan of every importing module's body, and no new fallback.

## Result

Two initial checks failed on f044b0e13f6aa6. Startup trapped and four
expected keys were missing. The first fix handled a re-export of an
existing binding, but missed a fresh binding in an intermediate module.
For instance, A exports `root`, B imports it and exports a fresh
`const copied = root` and a function returning `copied`. C imports both.
Scanning C before B and A missed both `copied.Symbol` and `getCopy().Map`.

The worklist now returns both keys in both orders. All three #10072
tests passed, including the comparison of module initialization with
Node. Separate controls exercised an import cycle, a chain of 129
imports and two paths of different lengths into the same module. With
each input in both orders, two different key filters shared a single
resolution of each import name. The earlier focused run also covered
construction, shadowing and reaching a built-in through a member.
TypeScript 7, Prettier and Biome passed on the worklist revision.

The early isolated package check matched Node for all 3 static and 24
runtime-input comparisons using the published words and kebabCase
defaults. Both matched the named exports from lodash.js in Node.

The compiler change leaves package sources and measurement wiring
unchanged. The separate #10073 task covers the lodash-es workload,
its public-entry checks and the measurements.

The analysis follows actual ESM bindings the existing scan recognizes.
Arbitrary objects returned by unknown callees and dynamic property paths
still receive no new guarantee.
