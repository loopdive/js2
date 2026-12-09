---
id: 7935
title: "Prepared path: a global-code literal eval site by any spelling — (0, eval), (eval), added string literals"
status: done
completed: 2026-12-09
created: 2026-12-09
updated: 2026-12-09
priority: medium
horizon: s
feasibility: easy
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7363, 7354]
---

# A global-code literal eval site by any spelling

## Problem

On the Prepared path a literal eval in global code of a Script runs its text as a called script of the program
(#7363: kinds `eval`, `completion-eval`, `lexical-block-eval`, `global-var-eval` in `src/ir/literal-dynamic-code.ts`).
The site predicate asks for exactly `eval(<one string literal token>)`. Two other spellings of the same evaluation
fall through to "eval statement has no eval provider in <module-init>":

- `(0, eval)("…")`, the indirect eval. PerformEval runs it as sloppy global code. In global code of a Script that
  is what the direct call runs, except that the text never inherits the Script's strictness.
- `eval("…" + "…")`: test262's generated Annex B switch tests build the text from added literals.

Measured on the ES5 Prepared census of 2026-12-08/09 (main 5f97e0aa and a9df2da8, local, standalone, honest oracle,
`/tmp/all-base.jsonl`): 185 ES5 files are that compile error at `<module-init>`. 88 of them are
`annexB/language/eval-code/indirect/` (every file there with a statement site; none of the 160 passes) and 22 are the
`annexB/language/eval-code/direct/global-switch-*` files; the direct single-literal siblings of both already pass
for the cases the two global kinds admit.

Split against the open eval work: PR #7835 (#7363, "lexical environments of closed caller evals") changes the
caller-eval kinds (`isolatedActivationEvalText`, `isolated-activation-eval.ts`) and `builtin-global-binding.ts`.
This issue changes only what a global-code site may look like and uses none of that PR's code.

## Implementation Plan

Target structure: one question, "which global `eval` does this call name, and on what constant text", asked once.

- `src/eval-call-shape.ts` (pure syntax, already the owner of the `(0, eval)` shape): `evalCallee(call)` is the part
  of `exactGlobalEvalStatement` that names the callee (direct, through parentheses, or exactly `(0, eval)`), exported;
  `exactGlobalEvalStatement` is that plus its statement and argument rule. No second callee matcher.
- `src/ir/literal-dynamic-code.ts`: `globalEvalOfConstantText(call)` replaces the two copies of "unshadowed `eval`,
  one argument, a string literal" at the head of `literalEvalText` and `globalDeclarationEvalText`. It answers the
  text (`constantStringValue`, the fold the caller-eval kinds already use) and whether the text inherits the Script's
  strictness (a direct eval only). `calleeIsUnshadowedGlobal` keeps the `Function` sites and shares the scope rule
  through `isUnshadowedGlobal(reference)`.
- The two readers of a site's callee, the pristine-`eval` proof and `literalDynamicCodeCallees` (the references the
  closed-program write proofs discount), ask `calleeReference(site)`: the `eval` identifier itself, not the call's
  callee expression, which for `(0, eval)` is the comma.
- Unchanged: every rule after the callee and the text (global code only, the kinds' declaration proofs, the receipt,
  the lowering). The caller-eval kinds keep `calleeIsUnshadowedGlobal`: a function-level indirect eval is global
  code, not its caller's, and is not this issue.

Acceptance:

- the indirect and added-literal files pass wherever their direct single-literal sibling passes; no ES5
  pass → not-pass on the measured subset;
- quality: the site predicate has one head (no third copy of the callee/argument check), and no reader of a site
  takes `site.expression` for the `eval` reference.

## Result

Census (2026-12-09, branch on main a9df2da8 against the 2026-12-08/09 main census, local, standalone, honest oracle,
`--harness real --jobs 1`), 972 files: all 442 files of the ES5 eval family, the 94 other ES5 files that spell
`(0, eval)`, `(eval)(` or an eval of added literals, and 436 passing ES5 files that name `eval` or `Function(`.

| base → branch | files |
| --- | ---: |
| compile error → pass | 46 |
| pass → pass | 436 |
| pass → not-pass | 0 |
| unchanged not-pass | 489 |
| skip | 1 |

The 46: 36 in `annexB/language/eval-code/indirect/` and 10 in `annexB/language/eval-code/direct/global-switch-*`.
Each family now mirrors its direct single-literal sibling; what still refuses there is the sibling's own gap:

- 81 files still "eval statement has no eval provider": the text is outside the two global declaration kinds
  (`block-scoping` writes its function's name, `existing-fn-*` declares a top-level function in the text,
  `no-skip-try` has a `catch`).
- 20 "global eval declarations: unmodelled binding" (`existing-var-update`, `existing-block-fn-update`: the entry
  declares the published name too).
- `language/eval-code/indirect/cptn-*` (10 files, expression position) are not sites yet: their texts complete with
  no value, which is its own issue (#7950).

Not measured: the caller-eval families (117 files that fail inside a function) are #7835's and unchanged here.

Tests: `tests/issue-7935-global-eval-spellings.test.ts` (16, node agreement and named refusals).
`tests/issue-7363-prepared-eval-refusal.test.ts`: its `(0, eval)("1")` row now pins the computed-source refusal; nine
rows that were already red on main (their programs compile since #7354/#7926) are restated as "compiles as an ordinary
callee" or with today's gap, so the file is green (91/91) and the hook can run it.
