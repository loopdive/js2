---
id: 7980
title: "Prepared IR path: Annex B eval admission — first-evaluation dynamic-code sites, catch and scoped stores in publishing global eval"
status: done
assignee: ttraenkler/claude-ir-annexb-eval
created: 2026-12-15
updated: 2026-12-15
completed: 2026-12-15
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7363, 7487, 8031, 8027, 8016, 7835]
---

# #7980 — Annex B eval admission on the Prepared path

## Problem

The largest ES5 family still refused on the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) is
eval code: Annex B.3.3 block functions inside direct and indirect eval
(`annexB/language/eval-code/{direct,indirect}`), plus `language/eval-code` and `annexB/language/global-code`.

Measured 2026-12-15 on main `68cde243` (`scripts/ir-census/prepared-census.mts --harness real --jobs 2`), all 680 ES5
files of the three directories:

| Directory | ES5 files | pass |
| --- | ---: | ---: |
| `annexB/language/eval-code` | 469 | 303 |
| `annexB/language/global-code` | 153 | 128 |
| `language/eval-code` | 58 | 0 |

Refusal buckets of the 248 non-passing files (one skip aside):

| Files | Label | Test cases |
| ---: | --- | --- |
| 72 | `Function literal: the global Function is not pristine (#7487)` | `*-global-init`, `*-existing-global-init`, `*-existing-non-enumerable-global-init` (all `fnGlobalObject.js` + `propertyHelper.js`) |
| 46 | `eval statement has no eval provider` | `*-eval-global-block-scoping` (16), `*-eval-global-no-skip-try` (16), skip-early-err, parse-failure |
| 38 | `identifier "…" is not in scope` | skip-early-err for/for-in/for-of/switch/block, `language/eval-code` |
| 32 | `global eval declarations: unmodelled binding or global object mutation` | `*-existing-block-fn-update`, `*-existing-var-update` |
| 19 | FAIL: `eval statement has no eval provider` (abort body) | `func-*-eval-func-no-skip-try` (8), parse-failure |
| 17 | `eval literal: the global eval is not pristine (#7363 A4)` | `*-existing-global-update` |
| 13 + 6 + 4 + 1 | `direct call to "eval" has no exact AST-site plan` and others | `language/eval-code` completion / env-record files |

### Why the 72 `Function` sites refuse

`fnGlobalObject.js` is `var __globalObject = Function("return this;")();`. `literalDynamicCodeSiteRefusal`
(`src/ir/literal-dynamic-code.ts`) refuses a `Function` site when `ambientThisMayBeGlobal` (the global object escapes)
and `mayWriteGlobalKey(…, "Function", …)` (`builtin-global-binding.ts`). For these programs every disjunct of
`mayWriteKey` holds, all because of `propertyHelper.js`: `ambiguousGlobalReads` (computed reads `obj[name]` with an
unknown key), `writtenKeys === undefined` (computed stores `obj[name] = v`, `delete obj[name]`, and the alias
`var __defineProperty = Object.defineProperty`, which counts as a write of every key on any object),
`sourceMayWriteUnspelledMember`, and `sourceMayWriteBindingUnseen` (a reflective name). Each is a true statement about
the program as a whole: `verifyProperty(global, "f", …, { restore: true })` really writes keys of the global object
through computed names. A precise key-flow analysis of the harness would not remove them. What the proof misses is
*when* the site runs: it is the first evaluation of the program, before any of that code.

## Implementation Plan

Measured yield on `68cde243`: the 32 files `*-eval-global-block-scoping` and `*-eval-global-no-skip-try` (direct and
indirect × 8 forms) are the largest buckets one general mechanism opens; the 72 `Function` files move one refusal
further (their next stop is below).

1. **A dynamic-code site that is the program's first evaluation** (`literal-dynamic-code.ts`). Before the first
   statement that runs anything, only GlobalDeclarationInstantiation (§16.1.7) has run, which calls no user code, so
   the realm's `eval` and `Function` are unwritten there whatever later code does. `readsBeforeAnyCode(callee)`
   (new `src/ir/analysis/first-evaluation.ts`): the site is in the program's only startup script
   (`soleStartupScript`: every source but the literal texts, found only when a receiver may write), the statements
   before its statement run nothing (`runsNothing`: declarations, empty and string literal statements, a directive
   prologue among them), and each step up to that statement is the part its
   parent evaluates first (`evaluatesFirst`: callee, member object, parentheses, first declarator's initializer).
   Such a site skips the receiver-write check (`ambientThisMayBeGlobal` / `mayWriteGlobalKey`); the pristine-name
   check still applies. One rule for both kinds (`eval`, `Function`) in the existing admission loop.
2. **Catch clauses in a publishing global eval** (`global-var-eval.ts`, `publishingEvalNames`). A catch's own
   declaration is its parameter, not a var. A `var` named like an enclosing catch parameter stays refused
   with or without an initializer (B.3.5: in the catch body it names the parameter, which the script var model,
   `isModuleInitVarList`, does not model either), through the one shared predicate `catchParameterIsRedeclared`
   (`src/shared/var-declaration-lists.ts`).
3. **Stores in a publishing global eval are judged by scope** (`global-var-eval.ts`). The blanket refusal of any
   identifier store in the text goes; `hasConflictingEvalVarUse`, which already refuses every store of a published
   name, now leaves out a store that resolves below its script. New `resolvesBelowScript` in
   `src/ir/analysis/ast-scope.ts`, beside `resolvesInFunctionVarEnvironment`, which it reuses: a block's, switch's,
   loop head's, catch's or static block's own declaration (`scopeNames`), the implicit block of an `if` clause's
   function (B.3.4, `annexBDeclaringRange`), or a function's variable environment. It never over-approximates (the
   function-scope over-approximation of `scopeNames` is not asked), so a store it rejects is still a conflict.

Reuse: `scopeNames`, `resolvesInFunctionVarEnvironment`, `annexBDeclaringRange`, `identifierWritesOf`,
`catchParameterIsRedeclared`. `resolvesBelowScript` and `namesBeforeScript` share one ancestor walk
(`namesBelowScript`, parameterised to leave out function scopes). One new module, `src/ir/analysis/first-evaluation.ts`
(the evaluation-order proof; a `scripts/compiler-boundaries.json` row).

Acceptance:

- Correctness: the 32 block-scoping / no-skip-try files pass; no pass → not-pass on the 680 files or on the 1,200-file
  ES5 sample (`/home/user/lanes/s5.txt`); Node-agreement and refusal pins in
  `tests/issue-7980-annexb-eval-admission.test.ts`.
- Code quality: each rule lives next to the predicate it refines (admission loop, publishing-name walk, conflict walk,
  scope analysis), no duplicated scope walk or predicate, gates (loc, func, coercion, oracle, dead exports) green
  without grants.

## Result (2026-12-15, branch `claude/ir-annexb-eval` on `68cde243`)

680 ES5 files, real harness, base = main `68cde243`, branch = this change:

| Directory | files | base pass | branch pass |
| --- | ---: | ---: | ---: |
| `annexB/language/eval-code` | 469 | 303 | 335 |
| `annexB/language/global-code` | 153 | 128 | 128 |
| `language/eval-code` | 58 | 0 | 0 |
| **total** | 680 | 431 | 463 |

- 32 compile error → pass, 0 pass → not-pass.
- ES5 guard, 1,200-file sample `/home/user/lanes/s5.txt` (base: `/home/user/lanes/s5.jsonl`, main `68cde243`):
  959 → 976 pass, 0 pass → not-pass (the 17 gains are sample members of the 32).
- 24 `annexB/language/global-code/*-global-init` files (no eval) move compile error → fail: their `Function` site is
  admitted and the program now stops at run time in the named native-realm abort
  `builtins:unmodelled:%GlobalObject%` (an unmodelled key of the escaped global object). A named abort, not a
  silent wrong answer.
- The 48 eval files of the 72 now stop at `eval statement has no eval provider`: their eval text declares
  `var global`, a host global name (`isProvidedGlobalName`) that `publishingEvalNames` refuses.

Pinned in `tests/issue-7980-annexb-eval-admission.test.ts`; the #7363 A4 and #7487 pins whose site was the first
evaluation now put a statement that runs code before it, so they still pin the refusal.

### Still refused, and why (next slices)

- `*-existing-var-update`, `*-existing-block-fn-update` (32): the main script declares the eval's published name;
  the eval's binding must then alias the script var's home instead of a fresh global property.
- The 48 `var global` eval files: `global` is no host global on standalone, but after that they need the
  publishing proof for `f` and `global` against `propertyHelper.js`'s computed stores on the global object.
- `*-existing-global-update` (16): a non-configurable global defined before the eval (`eval` not provably pristine).
- `func-*-eval-func-no-skip-try` (8): the isolated activation grammar (`isolated-activation-eval.ts`) admits no
  `try`/`throw` or member calls.
- skip-early-err for-in/for-of/destructuring-catch and `language/eval-code` completion files: owned by the #7363 lane.

## Adversarial review

A fresh-context review ran ~80 probes against Node (its harness: `.tmp/rv/`). Verdict: **sound under ~80 probes**.
No probe found a wrong answer; every disagreement with Node is a named refusal. Its quality findings:

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | `catchParameterNamed` (`global-var-eval.ts`) re-implements the private `catchParameterIsRedeclared` (`var-declaration-lists.ts`) | Fixed: `catchParameterIsRedeclared(clause, declarations)` is exported and is the one predicate; the script var model passes a list's declarations, `publishingEvalNames` the one declaration. |
| 2 | Its comment says a same-named `var` "initializes" the parameter, yet `catch (e) { var e; }` (no initializer) is refused too, where Node returns | Comment and plan reworded: refused with or without an initializer. Admitting `var e;` was tried: the refusal only moves to the script var model (`module-init unit contains a nested var declaration`: `isModuleInitVarList` refuses a list that redeclares a catch parameter), so refusing at select is the honest place. Pinned as a refusal row. |
| 3 | `resolvesBelowScript` duplicates `namesBeforeScript`'s ancestor walk; `bindingScope` is a third | Fixed for the two: one walk, `namesBelowScript(node, functionScopes)`; `namesBeforeScript` asks it with function scopes, `resolvesBelowScript` without. The if-clause function's implicit block (B.3.4) is in the shared walk, so `namesBeforeScript` now also counts that real binding: a superset, which both its callers (`isolated-activation-eval`, `ascii-prefix-loop`) treat as a refusal. `bindingScope` stays: it returns the innermost binding scope node, walks into the script's own scope and stops at an arguments-object owner; a names walk cannot answer that. |
| 4 | No Node-agreement rows for stores before Annex B declarations or the destructuring-catch skip | Fixed: `{ f = 7; function f(){} }`, the switch-case and duplicate-declaration variants, each direct and indirect (6 rows, all pass as Node does); a directive-prologue row; the destructuring-catch skip in a publishing eval (`catch ({ f }) {{ function f(){} }}` beside `g`) pinned as a refusal (a block function that stays lexical has no publishing-eval rule; outside a publishing eval it already passes). |
| 5 | `readsBeforeAnyCode` / `evaluatesFirst` / `declaresOnly` are general evaluation-order analysis in a 766-line file | Fixed: moved to new `src/ir/analysis/first-evaluation.ts` (compiler-boundaries row added); `literal-dynamic-code.ts` is 728 lines. |
| 6 | Narrating comment on `readsBeforeAnyCode`, broken line wrap | Fixed: the module doc carries the why (§16.1.7), each function one line of what it accepts. |
| 7 | `declaresOnly` treats a directive prologue as running code | Fixed (renamed `runsNothing`): a string literal expression statement evaluates nothing, so a directive (or any string statement) before the site is accepted. A template literal is not (it may hold substitutions). Pinned. |
| 8 | `soleStartupScript` is computed when no receiver may write | Fixed: computed on the first site whose receiver may write, once. |

After the fixes (branch, real harness, `--jobs 2`): the 680 eval files 431 → 463 pass (per-file statuses identical to
the first commit); the ES5 1,200-file sample (`/home/user/lanes/s5.txt`, diffed against `/home/user/lanes/s5.jsonl`)
959 → 976 pass; 0 pass → not-pass on both.
