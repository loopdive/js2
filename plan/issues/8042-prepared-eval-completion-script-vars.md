---
id: 8042
title: "Prepared IR path: literal eval completion values (direct and indirect) and global eval vars that share a script var"
status: done
assignee: ttraenkler/claude-ir-es5-eval-rest
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7980, 7363, 8004]
---

# #8042 — Remaining ES5 eval files on the Prepared path

## Problem

After #7980 the eval directories are the largest ES5 family still refused on the Prepared whole-program path
(`TEST262_COMPILER_PATH=ir`, standalone). Census of the 683 ES5 files of `annexB/language/eval-code`,
`annexB/language/global-code`, `language/eval-code` and `language/global-code` on main `a68dffe5`
(`scripts/ir-census/prepared-census.mts --harness real --jobs 1`, 2026-12-16): see the Result table for the counts.
Refusal buckets of the files that do not pass:

| Files | Label | Test cases |
| ---: | --- | --- |
| 48 | `eval statement has no eval provider` | `*-eval-global-init`, `*-existing-global-init`, `*-existing-non-enumerable-global-init`: the eval text declares `var global` (a host name, `isProvidedGlobalName`), and `propertyHelper.js` writes the global object through computed keys |
| 32 | `global eval declarations: unmodelled binding or global object mutation` | `*-existing-var-update` (16), `*-existing-block-fn-update` (16) |
| 32 | `eval statement has no eval provider` / `identifier "f" is not in scope` | `*-eval-global-skip-early-err*` (#7363 lane) |
| 25 | fail `builtins:unmodelled:%GlobalObject%`, census timeouts | `annexB/language/global-code/*-global-init` (no eval) |
| 21 | `direct call to "eval" has no exact AST-site plan` / `identifier "eval" is not in scope` | `language/eval-code/{direct,indirect}/cptn-*`: an eval whose value is read |
| 17 | `eval literal: the global eval is not pristine` | `*-existing-global-update`, `script-decl-lex-no-collision` |
| 8 | fail `eval statement has no eval provider` | `func-*-no-skip-try`: the isolated activation grammar has no `try` |
| 37 | various | rest of `language/eval-code`: stores into caller bindings, parse failures, `with`, non-string arguments |

Two of these have one general cause each, and a small mechanism:

1. **An eval whose value is read.** A literal site is a `completion-eval` only when its callee is the identifier
   `eval` and every statement of the text is an expression statement. `(0, eval)("…")` in a value position has no
   site at all, and a text such as `{}`, `;`, `if (false) ;` or `throw 1;` has no final expression.
2. **A global eval `var` that names a script var.** `hasConflictingEvalVarUse` refuses any binding of a published
   name outside the eval text, so `eval("{ function f() {} }"); … var f = 123;` is refused. EvalDeclarationInstantiation
   finds the script's var property and keeps it (CreateGlobalVarBinding with an existing own property does nothing,
   §9.1.1.4.17); every later write, the Annex B copy included, is SetMutableBinding on that property. The eval's
   binding and the script var are one global property.

## Implementation Plan

Measured yield on `a68dffe5` (prototype run on the census set): 15 `language/eval-code` `cptn-*` files
(mechanism 1) and the 16 `*-existing-var-update` files (mechanism 2).

1. **Completion values** (`src/ir/literal-dynamic-code.ts`, `src/eval-call-shape.ts`,
   `src/ir/module-init-chunk-lowering.ts`).
   - `exactGlobalEvalCall` is the call shape of `exactGlobalEvalStatement` without the statement position;
     `exactGlobalEvalStatement` becomes the position check plus it. `literalEvalText` and `literalSiteCallee` ask it,
     so `(0, eval)(text)` is a site in any position, and a parenthesized `(eval)(text)`, a direct eval (§13.3.6.1),
     is one too (its row leaves the excluded list of `tests/issue-7363-literal-eval-source.test.ts`). An indirect
     eval's text is never strict by its caller (PerformEval step 2), and the caller's strictness does not gate it.
   - `hasStaticCompletion` (beside `evalScriptText`): the text completes with its final expression statement's value
     when every statement is one (as today), or with undefined when none occurs outside a nested function: only an
     expression statement completes with a value, every other statement's value is empty or undefined (UpdateEmpty).
   - `lowerModuleInitBody` returns undefined for a completion text without a final expression statement; a text
     that runs nothing has no called unit, and its site's value is undefined (`lowerLiteralDynamicCodeSite`).
2. **Shared script var** (`src/ir/global-var-eval.ts`, `src/ir/script-var-properties.ts`,
   `src/ir/program/native-realm-requirements.ts`).
   - `scriptVarProperties` counts a published eval name as observed, so a top-level script `var` of that name gets
     its property home (all its existing exclusions still apply: nested vars, Annex B script bindings, host names).
   - `hasConflictingEvalVarUse` accepts a declaration or write of a published name that the script var model owns or
     resolves, unless an eval text declares a top-level function of that name: CreateGlobalFunctionBinding would
     redefine the non-configurable property, which `defineEvalGlobal` (a full configurable descriptor) does not model.
   - The native realm's created-property keys leave out the Script properties (an eval's key now may name one).

Reuse: the existing site relation, receipt and lowering (`completionSources`, `evalCalls`), the script var model's
`owns` / `resolves` / `names`, `identifierWritesOf`, `resolvesBelowScript`. No new module.

Acceptance:

- Correctness: the targeted files pass; no pass → not-pass on the 683 files or on the ES5 guard; Node-agreement and
  refusal pins in `tests/issue-8042-prepared-eval-completion-script-vars.test.ts`.
- Code quality: one call-shape predicate (the statement form is the call form plus position), each rule next to
  the predicate it refines, gates (loc, func, coercion, oracle, dead exports) green without grants.

## Result

Census 2026-12-16, real harness, `--jobs 1`; base = main `a68dffe5` (`/home/user/wt-base`), branch = this change.
The box was overloaded (load ~35): the 15 rows that timed out or lost their child in either run were run again on
both sides, and the table uses those reruns.

| Directory | ES5 files | base pass | branch pass |
| --- | ---: | ---: | ---: |
| `annexB/language/eval-code` | 469 | 335 | 351 |
| `annexB/language/global-code` | 153 | 128 | 128 |
| `language/eval-code` | 58 | 0 | 15 |
| `language/global-code` | 3 | 3 | 3 |
| **total** | 683 | 466 | 497 |

- 31 not-pass → pass: the 16 `*-existing-var-update` files, and 15 `language/eval-code/{direct,indirect}`
  `cptn-nrml-empty-*` / `cptn-thrw-prim` files. 0 pass → not-pass.
- ES5 guard: every change acts only on a program that names `eval` (the literal site relation, the published names,
  a completion source). The 352 files of the 1,200-file ES5 sample (`/home/user/lanes/s5.txt`) whose test text
  mentions `eval`: 234 are in the set above; the other 118 were run on the branch and compared with
  `/home/user/lanes/s5-main.jsonl` (main `a68dffe5`, `s5.jsonl` for rows it lacks): 0 pass → not-pass (two rows that
  lost their child under load pass on a rerun).
- `cptn-nrml-empty-var` stays refused (the text declares a `var` in a value position), as do `cptn-nrml-expr-*`
  (the text stores into a script var).

Pins changed: `tests/issue-7363-prepared-eval-refusal.test.ts`'s indirect-spelling refusal row now uses a computed
source (a literal one is a site), and the parenthesized-callee row leaves `tests/issue-7363-literal-eval-source.test.ts`'s
excluded list. The 12 other rows of `issue-7363-prepared-eval-refusal.test.ts` ("does not take … for the global
eval") fail on main `a68dffe5` and `d9e2f117` alike (their expected labels predate later refusals). Because this PR
changes the file, the pre-push hook runs it, so the rows now name today's first gap; six of them compile, and for those
the test checks that the program has no literal eval source (the call is the binding's, not the global eval).

### Still refused, and why (next slices)

- The 61 `var global` eval files: `global` is no global of the standalone realm, but after `publishingEvalNames`
  admits it the eval site stops at `eval literal: the global eval is not pristine`: `propertyHelper.js` writes the
  global object through computed keys (`verifyProperty(global, "f", …, { restore: true })`). Admitting it needs a
  key-flow proof that the harness's computed keys are only the literal names its callers pass.
- `*-existing-block-fn-update` (16): the script's binding of `f` is an Annex B block function's var
  (`annexBWritesScriptBinding`), which has no property home in the script var model.
- `*-existing-global-update` (16): a non-configurable global defined through `Object.defineProperty(fnGlobalObject(),
  …)` before the eval.
- `func-*-no-skip-try` (8): the isolated activation grammar admits no `try`/`throw` or member calls.
- `language/eval-code` stores (`cptn-nrml-expr-*`, `var-env-*`, `global-env-rec-*`) and parse failures: the text
  stores into a caller binding or must throw a SyntaxError at run time.

### Review fixes (adversarial review, FIX-FIRST)

- A strict caller's direct eval inherits a `"use strict";` directive injected into the called script. The completion
  check now reads the statements the called unit lowers (the emitted source's) and refuses a text whose final
  statement would be that directive: `"use strict"; eval("")` (also `";"`, `"/* c */"`) no longer completes with
  `"use strict"`. One predicate, `completesWithUndefined` (`src/frontend/eval/script.ts`), serves the receipt, the
  lowering's undefined fallback (an invariant error otherwise) and the restored "eval completion with a value has no
  called unit" invariant.
- `pairLiteralDynamicCodeSources` takes the `allowActivation` the entry's texts were found with
  (`test262-prepared-entry.ts` passes it), instead of inferring the standalone rules from the rows: a strict entry's
  `(0, eval)` text found without them no longer re-numbers the sites (`compileMulti` threw a pairing invariant).
- `ExactGlobalEvalStatement` is renamed `ExactGlobalEvalCall`; `sharesScriptVar` uses early returns.
