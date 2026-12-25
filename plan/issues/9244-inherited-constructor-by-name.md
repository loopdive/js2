---
id: 9244
title: "Prepared path: `constructor` by its bare name"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: conformance
area: ir
language_feature: with
es_edition: ES2020
goal: ir-full-coverage
sprint: current
related: [7586, 9090, 9169]
---

# #9244 — `constructor` by its bare name

## Problem

The global object inherits `constructor` from `Object.prototype`, as it does `toString`. The IR path knew this for the
methods only (#7586, #9090) and refused a program with a bare `constructor`: "identifier "constructor" is not in scope".
Three ES2020 files read it in `with (import("./m.js")) { … }`, where the promise has it.

## Implementation Plan

- `isObjectPrototypeMethod` becomes `isObjectPrototypeName` and holds `constructor` too. `builtin-global-binding.ts` and
  `identifier-read.ts` ask it already, so the read asks `Object.prototype` when it runs.
- `namesGlobalConversion` (`source-plain-objects.ts`) becomes `namesInheritedGlobal`: a program that names it holds the
  Object family, else the read would find nothing.

Acceptance criteria: the three files pass; one rule for all names the global object inherits.

## Result

The three files `test262/test/language/expressions/dynamic-import/syntax/valid/nested-with-expression-*.js` pass (IR path, standalone, 2026-12-25). A call
of that constructor by the bare name stops by name, as a call of any built-in that the program reaches only as a value.
A program that assigns to or deletes a bare `constructor`,
or names `globalThis.constructor` as a write target, stays refused. After a write to `Object.prototype.constructor` the bare
name reads the new value, as the specification says; Node's own global object has another prototype in between. 48 other files answer as in CI's run of main
`3c14229844`, and the 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

Tests: `tests/issue-9090-inherited-global-conversions.test.ts`. One there expected a refusal that #9169 replaced by the right answer; it now compares that answer with Node.
