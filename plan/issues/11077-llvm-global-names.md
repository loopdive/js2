---
id: 11077
title: "Octane: LLVM refuses the globals of functions with a $ in their name"
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: codegen
goal: performance
related: [10912, 10170, 11079, 11080]
---

# #11077: globals of functions with a `$` in their name

## Problem

On the website's benchmark page five Octane programs had no figure for linear memory and native: Crypto, NavierStokes,
EarleyBoyer, CodeLoad and Typescript (`benchmarks/results/octane.json` of 2027-01-02 04:42Z, compiler ac8b95e2c). Clang
stopped with `Bad $ operand number in inline asm string: 'global.get global0.fn_BlockHasher_priv_take$general.0'`.

`StableGlobalNames` names a global after the first function that uses it. Since #10912 such a name can end in `$general`.
LLVM code for WebAssembly reads a global in an assembler text, where a `$` is an operand.

## Implementation Plan

- `src/native/stable-names.ts`: the version for all that a guess does not fit is called `fn_f.general.0`, no longer
  `fn_f$general.0`. So no name has a `$`, in functions and in the globals named after them. No two names become the same:
  other names have no `.` before their number.
- `llvm-definitions.ts` and `webassembly/join-object.ts` read the new name.
- Acceptance: a module with such a function goes through LLVM and answers the same. Crypto passes in all lanes of
  `benchmarks/octane/run.mjs`.

## Result

Run locally, Crypto, NavierStokes and EarleyBoyer pass for linear memory and native. CodeLoad gets past
clang and then needs an engine for its run-time code (#11080). Typescript was not run locally. The new test in
`tests/issue-10170-llvm-optimizer.test.ts` fails without the change.
