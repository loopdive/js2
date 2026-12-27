---
id: 9560
title: "Prepared path: isNaN as a value beside a library, and globalThis.Temporal without one"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2019
goal: ir-full-coverage
sprint: current
related: [8213, 8718, 8873, 9279, 9567]
---

# #9560 — Names of libraries on the global object

## Problem

Measured on main `552b9ba5a` (2026-12-25) for `Function/prototype/toString/built-in-function-object.js`, which stops since
the Intl library (#8873) is on main. Two causes, each a stop in small programs too:

- `var f = isNaN;` in a program that names `Intl`. The library declares `var { isNaN } = Number` at its top level, and
  `detachedGlobalFunctions` took each source's names for globals, so the realm left out `isNaN`.
- `globalThis.Temporal` in a program without that library. The read did not count as one that the object's storage may lack,
  because the name is a provided one.

## Implementation Plan

- `global-function-values.ts`: #9567 fixed the first cause on main in the meantime, for the names of every module; this issue
  adds the test with a library.
- `script-var-properties.ts`: `realmOwnsGlobal`, which `declared-global-keys.ts` and two others ask already, replaces the
  pair of tests that counted `Temporal`, `Intl`, `window` and the later TypedArrays among the realm's names.

## Acceptance criteria

- Both programs answer as Node does; the output of other programs stays the same.
- No new predicate: the question whether the realm has a global has one answer.

## Result

- `tests/issue-9560-names-of-libraries.test.ts`.
- 805 programs of `scripts/prepared-byte-identity.mts`: the same bytes as main.
- The test262 file runs to its end. It needs about 3 GB and 50 s, as it compiles the whole Intl library: it passes in CI once
  the runner takes that library compiled (#9390).
