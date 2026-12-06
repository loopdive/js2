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
related: [6979, 7860, 7861]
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

- **Same compiled source.** No `directEval: "reified-host"` option.
- **Link the interpreter provider** with `instantiateRuntimeEvalNamespace` (`scripts/runtime-eval-provider.mjs`).
  Read it from the `.test262-cache` that `node scripts/build-runtime-eval-provider.mjs` writes.
- **Compile-shape rows, which always run:**
  - none of the three removed imports is present, and the module imports `js2wasm:runtime-eval`;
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
- 6/6 with the provider built;
- 2 passed / 4 skipped without it;
- no row asserts a removed mechanism.

## Result

Both acceptance cases hold locally (Node 22).

Observations for the lead (not changed here):

- `eval("missingDirectEvalName")` throws a `ReferenceError` whose message is "intrinsicErrorConstructor is not
  defined", not the missing name. The provider seems to report its own internal error. The row checks only `name`.
- `buildImports(..., { dynamicCode: "deny" })` no longer stops eval in a compiled module, because no host import is
  involved. `src/runtime-node-eval-worker.ts` and the `evaluator` policy have no caller left on that path.
- CI's root-suite shards build only the refusal provider (`--refusal-only`), so the behaviour rows skip there. Running
  them in CI would need the full provider in the shard's preparation step.
