---
id: 8141
title: "Prepared IR path: literal Function sites with primitive pieces, local bindings, HTML-like comments and SyntaxError texts"
status: done
assignee: ttraenkler/function-ctor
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
related: [7487, 8134, 7363]
---

# #8141 — Literal `Function(…)` sites on the Prepared path

## Problem

A `Function(p1, …, body)` / `new Function(…)` site becomes a program source (`literal-dynamic-code.ts`, #7487) only
when every argument is a string literal and the assembled declaration is a valid separate script that binds and
stores nothing. Every other site lowers as a dynamic `%Function%` call (`dynamic operation Function(…) (dynamic code)
has no Prepared intrinsic`). ES5 test262 rows that miss it:

- a primitive argument that is not a string (`new Function("a,b,c", null)`, `Function(1)`, `void 0`);
- a body with a local `var` or a store into its own binding (`var x = 1; this.y = 2; return "OK"`);
- an Annex B HTML-like comment in a piece (`Function("\n-->")`, `Function("<!--", "")`);
- a text CreateDynamicFunction rejects (`Function('a', 'a', '"use strict";')`, a strict `with`), which should throw
  a SyntaxError at the site.

## Implementation Plan

Measured 2026-12-18 on `origin/claude/es5-ir-eval-globals` f647333f (PR #8234's head, this branch's base): the family
list `.tmp/family.txt` (89 ES5 files whose census row names one of the three Function refusals) is 0 pass, 79
compile_error, 10 fail. By sub-shape (hand classification of the sources): non-literal or non-string pieces ~40
(about 15 primitive constants, the rest objects with `toString` or `var`-held strings), local bindings ~9, HTML
comments 6, SyntaxError texts ~8, `Function.call(…)` 7, and 12 refused as "global Function is not pristine" because
an observed `f.constructor` / `Function` value revives the harness `$262.evalScript` shim.

Target structure, all in the existing literal-dynamic-code mechanism:

- `src/shared/literal-string-value.ts`: `primitiveToStringValue`, ToString of a spelled primitive, beside
  `constantStringValue`.
- `src/ir/literal-dynamic-code.ts`: one `literalFunctionPieces(site)` (callee check, ToString of the pieces, HTML
  comment rewrite) that `literalFunctionText` (valid sites) and the new `rejectsLiteralFunctionText` (SyntaxError
  sites) share; `syntaxErrorEvalSites` becomes `syntaxErrorSites`, one walk for both kinds; the receipt gains
  `syntaxErrorFunctionSites`, folded into the pristine admission and callee set by `literalFunctionSites(code)`.
  `isSeparateScript` takes the dynamic function's declaration and checks `leavesOwnScope` (no `eval`, every
  identifier store `resolvesBelowScript`) instead of `bindsOrEvaluates`.
- `src/frontend/eval/script.ts`: `evalTextCertainlyThrows` and the new `sloppyScriptCertainlyThrows` share one
  `certainlyThrows` core; `htmlCommentsAsLineComments` beside `hasHtmlLikeComment`; diagnostic 1138 joins the sound
  codes. `early-errors.ts` gains the strict `with` rule (§14.11.1), which it lacked.
- Lowering: the eval-only `literalEvalThrows` hook becomes `literalSyntaxError(site)`, one arm for both kinds.
- `deadcode-elide.ts`: its eval-text callback becomes `LiteralDynamicTexts` (eval and Function), so a site the
  Prepared lane folds no longer counts as unknown dynamic code; the default keeps the old string-literal behaviour.
- `source-dynamic-contracts.ts`: a literal Function site's arguments count as converted (`converts` widened to
  `new`), so a `null` piece is no implicit dynamic flow.

Quality criterion: no second site predicate or lowering arm; the eval and Function SyntaxError paths share their
proof, walk and lowering.

## Result

Family list (89 files), base f647333f → branch: 0 → 22 pass. On the 249-file related list (family, every ES5 file
spelling `Function(`, and every ES5 file with `with` and dynamic code): 28 gained, 0 lost (also
`12.10.1-{5,10,12}-s.js` via the strict-`with` early error).

Re-measured 2026-12-18 after merging main (PR #8234 landed): branch = merge c680fdea1 plus the review fixes (the tree of the commit that adds this table), base
main d9bd1558f. Census command (each list, `--jobs 1`):
`npx tsx scripts/ir-census/prepared-census.mts --files <list> --out <out.jsonl> --harness real --jobs 1`.

| List | Base | Branch | Gained | Lost |
| --- | --- | --- | --- | --- |
| Family, `.tmp/family.txt` (89) | d9bd1558f (own base worktree): 0 pass, 79 compile_error, 10 fail | 22 pass, 63 compile_error, 4 fail | 22 | 0 |
| ES5 guard, `es5-guard1500.txt` (1500) | lead's `main.jsonl` (da995e6f): 1257 pass | 1274 pass | 17 | 0 |
| ES2015 guard, `es2015-guard600.txt` (600) | lead's `es2015-base600.jsonl` (da995e6f): 327 pass | 355 pass | 28 | 0 |

The guard gains include main's own progress since da995e6f; with zero LOST rows no row needed confirming on the
d9bd1558f base worktree. gc byte identity: not measurable any more, main rejects `target: "gc"` at compile
(#8110, in d9bd1558f); the standalone hashes of the review's five strict-`with` programs differ from base only
where the lane changes behaviour (strict `with` in eval/Function texts now an early SyntaxError).

Found by review, pre-existing since #7487 and filed as #8145: `Function("this", "")` and `Function("", "yield 1")`
create a function instead of throwing a SyntaxError (TypeScript accepts a `this` parameter and sloppy `yield 1`).

## Review

Adversarial review (fresh context, diff + plan): verdict **ready**, with these findings.

| Finding | Severity | Resolution |
| --- | --- | --- |
| Result defers the guards to the lane report | should-fix | Fixed: the table above records them. |
| `literalFunctionPieces` recomputed up to four times per site (`literalFunctionSiteTexts` → `rejectsLiteralFunctionText` re-derives pieces and parses again) | should-fix | Fixed: `rejectsFunctionPieces(pieces)` takes the pieces; `rejectsLiteralFunctionText` and `literalFunctionSiteTexts` each derive them once. |
| Strict-`with` early error says "in strict eval code" though Function texts report it too | nit | Fixed: "in strict mode code" (only invalid programs see it). |
| `isLiteralFunctionSite` and `literalFunctionSites` both spell `functionSites ∪ syntaxErrorFunctionSites` | nit | Fixed: `isLiteralFunctionSite` asks `literalFunctionSites`. |
| `Function("this","")`, `Function("","yield 1")` compile and don't throw | pre-existing | Filed as #8145 (status ready). |

Remaining in the family: pieces that are objects or `var`-held strings (needs value analysis / running `toString`),
the 12+4 rows the revived `$262.evalScript` shim makes "not pristine" (global-object model), `Function.call(…)` (7),
bodies that store into globals or name `eval` (`eval = 42`, `arguments = 42`, `var eval`), and bodies whose
global writes are read back (`this.y = 2; … y`).
