---
id: 7923
title: "for-in over Number/String/Object aborts once a sloppy receiver binding holds the global object"
status: done
created: 2026-12-08
completed: 2026-12-08
assignee: ttraenkler/claude
priority: critical
goal: core-semantics
related: [7737, 7609, 7739]
---

# for-in over Number/String/Object aborts once a sloppy receiver binding holds the global object

## Problem

PR #7981 ([#7737](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7737-prepared-function-this-dispatch))
made a sloppy function's `this` the realm global object (`dynamicCurrentThis`), so every program whose harness has a
receiver-binding sloppy function (test262's `Test262Error`) now holds `%GlobalObject%`, an identity-only object.
Holding one switches on the kernel seal `abortIfUnmodelled` (#7609), which tested the identity-only *mark*. The bag of
an identity-only constructor (`%Number%`, `%String%`, `%Object%`) carries the same mark, so `for (var x in Number)`
trapped in `builtins:unmodelled:%Number%` ← `builtins:ownKeys` ← `js.object.for-in-keys`.

Four ES5 test262 files regressed on the Prepared path (ES5 is a completed edition):
`built-ins/Number/MAX_VALUE/S15.7.3.2_A4.js`, `built-ins/Number/MIN_VALUE/S15.7.3.3_A4.js`,
`built-ins/Object/prototype/S15.2.3.1_A2.js`, `built-ins/String/prototype/S15.5.3.1_A2.js`.
Bisected: main e5ed4cf639 passes, e5ed + #7981 fails, e5ed + #7982 passes. The widened object plan in
`programDynamicContracts` is not the cause (reverting it alone still trapped).

## Implementation Plan

- Module: `src/runtime/wasmgc/values/builtin-function-property-bodies.ts`, `abortIfUnmodelled` only (its callers:
  `ownKeys`, `preventExtensions`, the prototype walk's `parentLink`).
- The seal is about identity-only **objects** (#7609: their own keys, extensibility and [[Prototype]] link are the
  host's). An identity-only constructor's extensibility and link are modelled, and the own keys its catalog row omits
  are non-enumerable; a complete own-name query already refuses it by its own gate (`partialOwnNames`). So the seal
  keeps the cheap mark test and, inside it (after #7983's `known` escape), compares the storage with each held
  identity-only object's global (`ref.eq`) and calls that object's named abort directly
  (`abortIfIdentityOnlyObject`, replacing the mark-based `abortIfIdentityOnly`).
- Reuses `abortWhereMarked` and the objects' `unmodelledAbort`; drops the seal's use of the row dispatch.
- Quality criterion: one module changed, the replaced helper keeps its single caller, no new operand.

## Acceptance

- The four files pass with the CI runner (`tests/test262-chunk-dynamic.test.ts`, `TEST262_COMPILER_PATH=ir`,
  standalone, honest oracle).
- An ES5 sample (Number, Boolean, language/function-code, String/Object top-level and prototype files: 683 files)
  shows no new failure against origin/main.
- `tests/issue-7923-forin-wrapper-constructors.test.ts` pins for-in over Number/String/Object beside a sloppy
  receiver-binding function (agrees with node), and that for-in over the global object still aborts by
  `builtins:unmodelled:%GlobalObject%`.

## Result

- The 4 files: 4 failed on origin/main c4f551f95e, 4 passed with the fix (local CI-runner run, 2026-12-08).
- ES5 sample, 683 files, same runner: main c4f551f95e 138 fail, fix 134 fail; the difference is exactly the 4
  files, no new failure (so #7981's gains hold).
- Touched-area tests (#7354 C2, #7372, #7609, #7713, #7737, #7739): unchanged against main; the 4 red rows in
  `issue-7609-a1-kernel-seal`, `issue-7609-a1-sealed` and `issue-7609-module-top-level-this` are red on main too.
