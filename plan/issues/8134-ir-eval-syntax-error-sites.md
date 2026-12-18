---
id: 8134
title: "Prepared IR path: a literal eval whose text PerformEval rejects throws a SyntaxError at its site"
status: done
assignee: ttraenkler/eval
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: medium
horizon: s
feasibility: high
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7363, 7487, 7354]
---

# #8134 — Literal eval sites with a static SyntaxError on the Prepared path

## Problem

The Prepared path runs a literal eval only when its text qualifies as a script of the program
(`literal-dynamic-code.ts`, #7363): global code, no declarations or identifier stores, no static SyntaxError. A site
whose text PerformEval rejects before running it (`eval("'use strict'; var f = function () { eval = 42; };")`,
`eval("arguments = 10")` in strict code) qualifies as nothing, so its function is refused
(`eval statement has no eval provider`, `direct call to "eval" has no exact AST-site plan`) and becomes an abort
body that traps. These are most of the ES5 `*-s.js` strict-mode tests: `assert.throws(SyntaxError, function () {
eval("…"); })`.

Two proofs then also refused the program once the site was claimed:

- the dead-binding elision (`prepared-dead-bindings.ts`) treats a literal text that mentions `eval` as unknown dynamic
  code, which kept the unused `$262.evalScript` shim and its computed `eval`, so the global `eval` was not pristine;
- a sloppy function holding a direct eval counts as letting its `this` escape (`ownThisEscapes`), so
  `ambientThisMayBeGlobal` made the eval not pristine.

Neither holds for a text that never runs.

## Implementation Plan

Measured yield (2026-12-18, base main `da995e6f`, the 913 ES5 files that mention `eval`, Prepared census
`--harness real`): 397 of them do not pass; a static classification of their eval sites put ~34 in this bucket (a
literal text with a static SyntaxError), ~90 in Annex B global block-function evals, ~40 in non-literal texts.

- **Module.** The site predicate `rejectsLiteralEvalText` and the receipt's `syntaxErrorEvalSites` live in
  `src/ir/literal-dynamic-code.ts`, beside the relation's other site kinds. The site lowers in
  `literal-dynamic-code-lowering.ts` as one more arm of `lowerLiteralDynamicCodeSite`, through the resolver hook
  `literalEvalThrows` (`program-source-units.ts`), like `literalEvalCalledInit`.
- **Reuse.** Every eval site kind starts from one parsed-site helper, `literalEvalSite` (shape, unshadowed callee,
  constant text, HTML-like comment refusal, inherited strictness, parse, declared names, the refusal check
  `mayThrow`); the predicate is `evalTextCertainlyThrows` (`src/frontend/eval/script.ts`, beside
  `foldedEvalStaticSyntaxError`, sharing its early-error goal). The throw reuses `lowerUnresolvableRead`'s body,
  folded into `throwRealmError(id, message)`, which both call. Admission reuses the existing pristine-`eval` refusal:
  the sites join `literalEvalSites`.
- **No duplicate.** No new pass: the elision's existing `LiteralEvalText` hook returns no text for such a site, and
  `ownThisEscapes` takes the inert sites as a parameter.
- **Quality acceptance.** One predicate shared by the receipt and the elision; one lowering arm in the sibling shape;
  no new module; no growth grant.

## Result

Census (`scripts/ir-census/prepared-census.mts --harness real --jobs 1`, 2026-12-18, base `da995e6f` in a clean
worktree, branch on the same base, after the review fixes):

| set | files | base pass | branch pass | lost |
| --- | --- | --- | --- | --- |
| ES5 files mentioning `eval` (the family) | 913 | 475 | 519 (+44) | 0 |
| ES5 guard (1,500): files with `eval` or a `Function(` call (153 in the family + 166 more) | 319 | — | — | 0 |
| ES2015 guard (600): files with `eval` or a `Function(` call | 283 | 170 | 172 | 0 (2 flakes, pass alone) |

A guard file without an `eval` or `Function(` call is unaffected by construction: every changed path starts from
such a call (`literalEvalSite`, `functionTextIsValid`), `syntaxErrorEvalSites` is empty, and the elision hook and
`ownThisEscapes` answer as before.

**Soundness basis of the claim.** A site throws only when `evalTextCertainlyThrows` proves PerformEval rejects the
text; the sibling kinds still refuse on the looser `mayThrow`, which the proof implies, so a site is never both run
and thrown. The proof trusts TypeScript's parse only where it is the Script's: no `await` in the text, no escaped or
non-ASCII identifier. A parse diagnostic counts only when every one is on an allow-list (1109 Expression expected;
in strict code also 1121, a legacy octal literal); else the shared early-error check decides. Fuzz
(`.tmp/review/fuzz.mts`, every test262 `language`/`built-ins`/`annexB` body as an eval text, sloppy and strict, 95,562
cases, oracle node 22): 1 disagreement, a V8 bug: strict `(arguments, q = () => arguments) => {}` is a SyntaxError by
§15.1.1 (the test is `noStrict`; V8 accepts it). The proof's yield on the family is unchanged from the unsound
version (same 44 files).

Gains: `language/statements/function` 19, `statements/variable` 7, `eval-code/direct` 4, `directive-prologue` 4,
`eval-code/indirect` 3, others 7.

Not covered (next slices of the eval family):

- Annex B global evals with block functions (`annexB/language/eval-code/*/global-*`, ~90 files): the text publishes
  vars on the global object and verifies their descriptors; refused by `publishingEvalNames` (`var global`) or
  `hasUnmodelledPublishingEval`.
- A direct eval in a function whose text declares vars (`var-env-*`, ~38) or writes identifiers in global code
  (`eval("do … while (__condition < 5)")`, ~39).
- Non-literal texts (~43) and `eval` as a value (`var e = eval; e("…")`, ~15): no AOT route.
- `eval("return;")` (`parse-failure-5`): `hasScriptOnlyEarlyError` also flags `await`, which is not always an error
  in a sloppy Script, so it is not used as a positive claim.
- The same seam serves a literal `Function(…)` whose text is rejected (`literalFunctionText` returns no site today).

## Review

Adversarial review of `8ecab944`, findings and resolutions:

1. **Blocker, unsound claim** (sloppy `eval("010")`, `this?.#f`, escaped identifiers, `for ([a = 'x' in {}] of [])`,
   `var await;` threw SyntaxError). Fixed: `evalTextCertainlyThrows` (`src/frontend/eval/script.ts`), an allow-list of
   diagnostic codes by strictness plus the `await` and identifier refusals above. Fuzz 70 false positives → 0 (one V8
   oracle bug left, see Result). The reviewer's probes are rows of the test: the predicate rejects none of the valid
   texts, and the two runtime probes throw no catchable SyntaxError.
2. **Should-fix, duplicated pipeline.** Fixed: one parsed-site helper `literalEvalSite` that `rejectsLiteralEvalText`,
   `literalEvalText`/`evalScriptText`, `globalDeclarationEvalText` and `isolatedActivationEvalText` all call;
   `separateScript`'s callback shape became the boolean `isSeparateScript`, also used by `functionTextIsValid`. Side
   effects, all measured above: `globalDeclarationEvalText` now takes the call shape `exactGlobalEvalCall` like its
   siblings (a parenthesized direct `(eval)(…)` and a discarded indirect call outside statement position qualify);
   `literalEvalText`'s explicit strict-hashbang refusal is gone, the parse diagnostic 18026 refuses it through
   `mayThrow`.
3. **Nit, two sources of strictness.** Fixed: `literalEvalSite` alone computes the inherited strictness
   (`isStrictContext`), so every kind parses the same text the same way.
4. **Process.** The Result states the soundness basis.

