---
id: 7881
title: "`eval.call` / `eval.apply` lower to an `env::eval` import that bypasses the `deny` dynamic-code policy"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
goal: ir-full-coverage
sprint: current
depends_on: [7865]
# 2026-12-06 (#7881): +1 line in extern-declarations.ts, the `eval` skip beside its host-free ambient-stub siblings; the file is at its ceiling.
loc-budget-allow:
  - src/codegen/extern-declarations.ts
related: [6779, 6979, 7865]
---

# #7881 — `eval.call` / `eval.apply` reach host eval under `deny`

## Problem

Found by the adversarial review of PR #7915 (#7865), finding M1. It already happens on main `98e072f2`; #7865 did not
introduce it.

- `eval.call(null, s)` and `eval.apply(null, [s])` are not classified as eval calls (`classifyEvalCallExpression`,
  `src/codegen/expressions/calls.ts`, knows only `eval(s)` and `(0, eval)(s)`). They are lowered as a call on an ambient
  declared function and become an `env::eval` import with `intent: declared_function`.
- `resolveDeclaredFunctionImport` (`src/runtime.ts`) binds that import to `deps.eval`.
- With `buildImports(r.imports, globalThis, …)` under the default `deny`, `eval.call(null, "globalThis.PWNED=1; 40+2")`
  returns 42 and sets `PWNED`: the host realm's eval runs.
- Without `deps.eval` it returns `undefined` silently instead of throwing.

So `deny` (#7865) stops every path through the `js2wasm:runtime-eval` namespace, but not this one.

## Implementation Plan

Measure first, on current main:

1. A repro test (`tests/issue-7881.test.ts`) under the default policy with `deps = globalThis`, one row each for:
   - `eval.call(null, s)`, `eval.apply(null, [s])`;
   - `Function.call(null, "return 1")`, `Function.apply(null, ["return 1"])`;
   - `eval.bind(null)(s)`.
   Record which rows reach the host and what import each binary links (`r.imports`).
2. Grep the codegen for every other path that emits an `env` import named `eval` or `Function`.

Fix, standalone first. This is the plan:

- **Standalone (codegen).** On `--target standalone` / `wasi`, lower `eval.call` / `eval.apply` (and the `Function`
  forms that step 1 shows leaking) as `(0, eval)(s)` is lowered: indirect eval with the receiver ignored, through the
  `js2wasm:runtime-eval` namespace. That puts them under the policy the embedder links, and no ambient `env::eval`
  import is emitted. The change goes in the IR / shared lowering, not the frozen direct-AST path, wherever that seam
  allows it; if only legacy lowers these calls, the PR records why. The gate is the target, so JS-host (gc) output
  stays byte-identical.

**Needs the JS-host owner's OK (not the plan).** These close the hole on the JS host too. It is a `deny` hole in
existing code, a security fix rather than new host work, but each changes the JS-host lane:

- **A (gc codegen).** The same lowering on the JS-host targets. It changes gc bytes, limited to binaries containing
  these call forms, and the PR lists them.
- **B (JS-host runtime backstop).** `resolveDeclaredFunctionImport` (`src/runtime.ts`) never binds the ambient names
  `eval` or `Function` to the embedder's realm:
  - under `deny` the import throws `EvalError(DYNAMIC_CODE_DENIED_MESSAGE)`, by the same `withModuleTagThrow` route
    #7865 uses;
  - under the other policies it uses the linked `runtimeEvalProvider`;
  - without one it throws instead of returning `undefined`.

  No gc bytes change.

Constraints:
- Without the owner's OK, JS-host (gc) output stays byte-identical, and `src/runtime.ts` is not changed.
- Any deny path reuses `runtimeEvalImports` / `DYNAMIC_CODE_DENIED_MESSAGE` (`src/runtime/dynamic-code-policy.ts`) and
  adds no second deny message or stub.

## Acceptance criteria

- Standalone: every row of step 1 goes through the runtime-eval namespace. Under `deny` it throws the deny
  `EvalError`; under an allowing policy with a provider, it evaluates through the provider.
- JS host: unchanged (gc byte-diff identical) unless the owner approves A or B, after which the same rows hold there.
- Code quality: one deny path, shared with #7865. No per-name special case in `resolveDeclaredFunctionImport`
  beyond one set of reserved dynamic-code names.

## Result

**Measured on main `daf83eec` (step 1), by the imports each binary links** (`WebAssembly.Module.imports`):

| Form | standalone | standalone, `runtimeEvalProvider: false` | wasi | gc |
|---|---|---|---|---|
| `eval.call` / `eval.apply` / `eval.bind(…)(…)` | `env::eval` | `env::eval` | none | `env::eval` |
| `(0, eval)(s)`, `globalThis.eval.call`, `Reflect.apply(eval, …)` | runtime-eval | none | none | runtime-eval |
| `Function.call` / `Function.apply`, `new Function` | runtime-eval | none | none | runtime-eval |

Only the three reflective forms on the bare `eval` identifier leaked; the `Function` forms already go through the
provider (#4483). The Prepared whole-program path leaks the same way.

**Cause.** The ambient-stub pass (`collectExternDeclarationsImpl`, `src/codegen/extern-declarations.ts`) registers lib's
`declare function eval` as an `env.eval` import slot in `funcMap`. Two lowerings then resolve a bare `eval` receiver
through `funcMap` instead of as a value: the identifier `.call` / `.apply` arm in `calls.ts`, and the immediate
`f.bind(…)(…)` arm in `call-tail-dispatch.ts`. A stored `eval.bind(null)`, an alias (`const e = eval`) and
`globalThis.eval` already took the `%eval%` value path (`emitStandaloneIntrinsicEvalValue`) and the provider.

**Fix: one line, at the cause.** On host-free targets the ambient-stub pass skips `eval`, beside the other
standalone-native globals it already skips (`structuredClone`, `atob`, `queueMicrotask`, the timers). With no slot,
every reflective form takes the existing `%eval%` value path. This deviates from the plan's "IR / shared lowering"
wording: the slot is created in the shared pre-pass both pipelines read, so removing it there fixes the legacy and
Prepared paths at once, with no new lowering. Two narrower attempts were dropped:
- receiver guards in the two `funcMap` arms grew two god-files past their budgets;
- folding the check into `mappedFunctionIsForeign` added an import-cycle edge.

Fixes A and B (JS host) were not done; they wait on the owner, per the plan.

**After the fix:**
- **Standalone imports.** Every form (`call`, `apply` with a literal, `null`, `undefined`, array-like or spread list,
  immediate and partial `bind`) links only `js2wasm:runtime-eval`. With `runtimeEvalProvider: false` it imports
  nothing.
- **gc.** Unchanged: `env::eval`.
- **wasi.** Imports and behaviour unchanged (none). Bytes are not: see Byte identity.
- **Deny.** Under `buildImports(…, globalThis)` with the default `deny`, all five forms throw the deny `EvalError`,
  and `globalThis` is untouched. On gc, the same forms still return 42 and set the global: fixes A and B.
- **Semantics.** Run against the interpreter provider (`TEST262_FULL_RUNTIME_EVAL=1`), `eval.call` / `eval.apply` /
  `eval.bind` match `globalThis.eval.call` and `(0, eval).call` on every row:
  - `thisArg` is ignored;
  - `eval.call(null)` is `undefined`;
  - `thisArg` is evaluated before the source;
  - `null` args mean an empty list;
  - an array-like list works;
  - a `SyntaxError` is catchable.

  `typeof local` inside indirect eval throws on all three forms alike; that is existing provider behaviour.

**Verification:**
- `tests/issue-7881.test.ts`: 20/20, and all 20 fail on main.
- Related eval tests, head vs main (`JS2WASM_EVAL_ENGINE=interpreter`): 12 vs 16 failures, and every head failure
  also fails on main. `issue-6779-eval-policy` fails 10/11 on both; `es5-function-call-apply-null` fails 2 on head
  vs 6 on main.
- **Byte identity.**
  - **gc** cannot change: the skip is gated on `hostFreeEnvironment`. The sample byte-diff against `daf83eec` is
    IDENTICAL (2226/2226), and the review found 27 eval probes byte-identical on gc.
  - **wasi and standalone** change for a module that names `eval`. The slot no longer registers its
    `(func (param externref) (result externref))` type first, so the same types are emitted in a different order and
    indices shift. Type count and module size are unchanged (`typeof eval`: 77 types and the same size on base and
    head, for both targets), and imports and behaviour are unchanged on wasi. This is corrected by #7893: the
    original text claimed wasi was identical.
  - **Prepared:** `prepared-byte-identity` is identical (no sample program names `eval`).
- **Gates.** `loc` passes with the grant above; `func`, coercion, oracle-ratchet, dead-exports, import-cycles,
  flat-dir, typecheck, lint and compiler-boundaries (no new module) all pass.

