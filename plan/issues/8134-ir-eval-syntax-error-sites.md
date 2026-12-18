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
- **Reuse.** The predicate is the shared static half of eval (`parseEvalSource`, `foldedEvalStaticSyntaxError`,
  `evalCallerCapabilities` through it, `isStrictContext`) that the legacy fold and the runtime-eval provider already
  use. The throw reuses `lowerUnresolvableRead`'s body, folded into `throwRealmError(id, message)`, which both call.
  Admission reuses the existing pristine-`eval` refusal: the sites join `literalEvalSites`.
- **No duplicate.** No new pass: the elision's existing `LiteralEvalText` hook returns no text for such a site, and
  `ownThisEscapes` takes the inert sites as a parameter.
- **Quality acceptance.** One predicate shared by the receipt and the elision; one lowering arm in the sibling shape;
  no new module; no growth grant.

## Result

Census (`scripts/ir-census/prepared-census.mts --harness real --jobs 1`, 2026-12-18, base `da995e6f` in a clean
worktree, branch on the same base):

| set | base pass | branch pass | lost |
| --- | --- | --- | --- |
| 913 ES5 files mentioning `eval` | 475 | 519 (+44) | 0 |
| ES5 guard (1,500): its 153 `eval` files, all in the set above | — | — | 0 |
| ES2015 guard (600): its 15 `eval` files | 7 | 8 (+1) | 0 |

A guard file whose source has no literal eval call is unaffected by construction: `syntaxErrorEvalSites` is empty,
the elision hook and `ownThisEscapes` then answer as before.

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
