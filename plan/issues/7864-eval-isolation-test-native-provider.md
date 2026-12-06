---
id: 7864
title: "runtime-host-eval-isolation.test.ts asserts the removed host-eval imports: rewrite it against native eval"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: test
area: tests
goal: ir-full-coverage
sprint: current
related: [6979, 7860, 7861, 7865, 7866, 7867, 7868]
---

# #7864 — Rewrite the eval-isolation test against the native eval path

## Problem

`tests/runtime-host-eval-isolation.test.ts` is red on main. It is in the root-suite red list
`plan/log/root-suite-red-2026-12-06.tsv`. Its `beforeAll` asserts that the compiled module imports
`__extern_eval`, `__extern_direct_eval` and `__extern_new_function`, and #6979 S7 removed those imports. So every row
is skipped and the file fails.

The file's intent still matters: eval in compiled code must not reach the host realm's scope or state. Dynamic code
now runs in the native runtime-eval provider (`js2wasm:runtime-eval`), which is a separate Wasm instance.

## Implementation Plan

Test-only, in that file. The project lead decided: rewrite it, do not retire it.

- **Same compiled source, under both direct-eval lowerings:** the default (`legacy`) and `reified-host`. The original
  ran its direct-eval rows on `reified-host`, and the option still emits a different binary.
- **Link the interpreter provider** with `instantiateRuntimeEvalNamespace` (`scripts/runtime-eval-provider.mjs`).
  Read it from the `.test262-cache` that `node scripts/build-runtime-eval-provider.mjs` writes.
- **Compile-shape rows, which always run:**
  - under each lowering, the binary's imports include none of the three removed names, and they include
    `js2wasm:runtime-eval`;
  - the existing "default direct-eval lowering equals `legacy`" row stays.
- **Behaviour rows, kept from the original:**
  - host globals are invisible to eval, and eval globals do not reach the host;
  - eval-made objects and functions are usable synchronously;
  - direct-eval cells stay live;
  - standard errors reach compiled `catch` and the host.
- **These rows skip when no cached provider exists.** Compiling the provider inside a vitest fork runs out of heap
  (measured: OOM at the default 1 GB fork heap, after 3 minutes). The QuickJS-backed rows in
  `es5-this-binding-quad` / `es5-standalone-runtime-eval-aot-errors` skip the same way.
- **Dropped:**
  - the Worker timeout row and the `dynamicCode: "deny"` row, because they tested the Worker evaluator and the host
    policy, and neither is on a compiled module's eval path any more;
  - the Worker fixture build.

Acceptance:
- 11/11 with the provider built;
- 3 passed / 8 skipped without it;
- no row asserts a removed mechanism.

## Result

Both acceptance cases hold locally (Node 22). Review round 1 (REQUEST-CHANGES on 96ed58de) asked for three changes,
all made:
- run the behaviour rows over both lowerings;
- read import names and modules from the binary;
- build the provider module once.

Follow-ups, each filed as a plan on the docs PR:

- [#7865](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7865-native-eval-ignores-dynamiccode-deny):
  `buildImports(..., { dynamicCode: "deny" })` no longer stops eval in a compiled module, because no host import is
  involved any more.
- [#7866](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7866-retire-node-eval-worker-evaluator-policy): the
  Node eval Worker and the `evaluator` policy have no caller left. The `directEval` doc comment in `src/index.ts`
  still describes `env::__extern_direct_eval`.
- [#7867](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7867-runtime-eval-provider-missing-call-helpers):
  `eval("missingDirectEvalName")` throws "intrinsicErrorConstructor is not defined", because `call-helpers.ts` is
  missing from the provider.
- [#7868](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7868-root-suite-full-runtime-eval-provider): CI's
  root-suite shards build only the refusal provider, so these behaviour rows never run in CI.
