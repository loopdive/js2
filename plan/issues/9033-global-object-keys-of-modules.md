---
id: 9033
title: "Properties created through globalThis in programs of several modules"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: global-object
es_edition: ES2020
goal: correctness
related: [8143, 8414, 8718, 9014, 8762]
---

# Properties created through `globalThis` in programs of several modules

Two gaps on the Prepared path:

1. A program of several modules aborted at run time as soon as it touched a key of `globalThis` that no built-in has:
   `globalThis.v = 1` in one module, `globalThis.v` in another, or `const g = globalThis; g.v`. Only a program with one
   source at startup planned the keys of its global object (`scriptVarProperties`).
2. The bare name of such a property was refused, in a program of one source as well: `globalThis.v = 5; v` answered
   `identifier "v" is not in scope`. That is how polyfills and test setups are used.

## Implementation Plan

- **One plan for all modules.** A module declares no property of the global object, so nothing of the plan depends on
  which module is first. `scriptVarProperties` takes the sources that run at startup (`startup`) in place of the one
  `script`; `programDynamicContracts` asks it for a program of modules too. Several Scripts stay without a plan.
- **Bare names.** A key that a source writes through `globalThis` joins the names a write creates (`implicit`), so a name
  nothing binds reads the property, and a ReferenceError answers while it is absent. The writes come from the existing
  `memberWrites`; `isExpandoSymbol` knows the symbol TypeScript declares for `globalThis.v = …`.
- Not in it: the bare name of a key created only through an alias (`window.x = 1; x`), `Object.keys(globalThis)`, a built-in read through an alias (`g.Array`), indirect `eval` in a program of
  several modules, functions of a module without top-level code read as values.

### Acceptance

- The probe programs answer as Node 25 does; no test262 file that spells `globalThis` is lost.
- Programs outside the two gaps keep their bytes.
- Code quality: no second walk over the sources and no second list of the calls that define a key.

## Result

Measured 2026-12-24 against the branch of #9014 (`bfcf05062f`), IR path, standalone.

- 21 probe programs of two modules: 1 agreed with Node 25 before, 20 do now; `Object.keys(globalThis)` is the one left.
- 335 test262 files that spell `globalThis` or define properties of the global object: every verdict as before (47 pass,
  8 skipped; the others fail on the base too, mostly for dynamic code). No file of the suite needs the change.
- 805 proving programs keep their bytes.
- Five rows of three `issue-7363-*` files are red, on the base as well.
- Tests: `tests/issue-9033-global-object-keys-of-modules.test.ts`.

## Review

A reader with fresh context ran about 130 programs on both sides: no regression in an answer, "fix first" for size.

| Finding | Answer |
| --- | --- |
| A program of several modules whose methods return `this` grew by 6 % | fixed: module code is strict, so its `this` is no global object; two such programs have the base's size again |
| `window` and `self` as new names were refused | fixed: a standalone realm has neither, so a write creates them |
| `script` is only the first module | said in the code: what is asked of it concerns Scripts alone |
| A helper with one user, one filter twice, a rebuilt tuple | fixed |
| `scriptVarProperties` is long | two conditions moved out; a real split waits, since another lane works in it |
| Script: `var v; Object.defineProperty(globalThis, "v", { value: 7 }); v = 1; v` answers 1, not 7 | left: wrong on main too |
